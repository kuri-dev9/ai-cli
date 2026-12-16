import { cp, lstat, mkdir, readdir, readFile, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import matter from 'gray-matter';

import { appConfigDb, projectsDb } from '@/modules/database/index.js';
import { readCliSkills } from '@/modules/providers/services/cli-skills.service.js';
import type { CliSkill } from '@/modules/providers/services/cli-skills.service.js';
import type { SkillCli } from '@/modules/providers/services/disabled-skills.service.js';
import { providerSkillsService } from '@/modules/providers/services/skills.service.js';
import { resolveSkillSupportingFilePath } from '@/modules/providers/shared/skills/skills.provider.js';
import { parseFrontMatter } from '@/shared/frontmatter.js';
import type { LLMProvider, ProviderSkill, ProviderSkillCreateEntry } from '@/shared/types.js';
import {
  AppError,
  findProviderSkillMarkdownFiles,
  getClaudeHomeDirectory,
  readProviderSkillMarkdownDefinition,
} from '@/shared/utils.js';

const SKILL_FILE = 'SKILL.md';
const MAX_LISTED_FILES = 200;
const SKILL_CLIS = ['claude', 'codex'] as const;

/**
 * "모든 프로젝트에서 쓰기"를 이미 정한 스킬과 CLI. 기본값은 켜짐이며 여기에 없는 것에만 한 번
 * 적용한다. 그래서 사용자가 끈 것은 다시 켜지지 않는다.
 */
type EverywhereDecisions = Record<string, SkillCli[]>;

/** 스킬 폴더를 두는 자리 하나. */
type SkillRoot = {
  provider: SkillCli;
  dir: string;
  /** 프로젝트나 그 상위 폴더에 있으면 그 폴더. 없으면 모든 프로젝트에서 쓰는 자리다. */
  folder?: string;
};

/** 어떤 자리에 놓인 스킬 폴더 하나. 링크면 원본은 다른 곳에 있다. */
type SkillInstall = SkillRoot & { skillDir: string; isLink: boolean };

/** 설정 → 스킬 화면의 한 줄. 같은 원본을 가리키는 링크들은 한 줄로 합친다. */
type LibrarySkill = {
  /** 원본 폴더의 실제 경로. CLI 에 딸려 온 스킬은 `CLI:이름`. */
  id: string;
  name: string;
  description: string;
  origin: 'user' | 'folder' | 'bundled';
  /** origin 이 folder 일 때 그 스킬이 놓인 폴더. */
  folder?: string;
  path?: string;
  /** 화면에서 고치고 지울 수 있는지. CLI 나 다른 앱이 관리하는 스킬은 보기만 한다. */
  editable: boolean;
  providers: SkillCli[];
  /** 모든 프로젝트에서 쓰게 놓인 CLI. `link` 는 이 화면에서 끌 수 있고 `source` 는 원본 자체다. */
  everywhere: Partial<Record<SkillCli, 'source' | 'link'>>;
};

type SkillLibraryDependencies = {
  readProjectPaths: () => string[];
  readCliSkills: (provider: SkillCli, cwd: string) => Promise<CliSkill[]>;
  readDecisions: () => string | null;
  writeDecisions: (value: string) => void;
  now: () => Date;
};

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

const exists = async (target: string): Promise<boolean> => {
  try {
    await lstat(target);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
};

const badRequest = (message: string, code: string, statusCode = 400) => new AppError(message, { code, statusCode });

/** 폴더 이름과 부르는 이름을 같게 유지하므로 둘 다에 쓸 수 있는 글자만 받는다. */
const parseSkillName = (value: string): string => {
  const name = value.trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u.test(name)) {
    throw badRequest('스킬 이름에는 글자·숫자·하이픈(-)·밑줄(_)·점(.)만 쓸 수 있습니다(64자까지).', 'SKILL_NAME_INVALID');
  }
  return name;
};

const requireDescription = (value: string): string => {
  const description = value.trim();
  if (!description) {
    throw badRequest('설명을 적어 주세요. AI 는 설명을 보고 언제 이 스킬을 쓸지 정합니다.', 'SKILL_DESCRIPTION_REQUIRED');
  }
  return description;
};

/** 이름과 설명만 바꾸고 나머지 머리글(allowed-tools 등)은 그대로 둔다. */
const buildSkillMarkdown = (frontMatter: Record<string, unknown>, name: string, description: string, body: string): string => (
  // 긴 설명을 여러 줄로 접지 않는다(lineWidth 는 gray-matter 가 YAML 쪽에 그대로 넘긴다).
  matter.stringify(`\n${body.trim()}\n`, { ...frontMatter, name, description }, { lineWidth: -1 } as never)
);

/**
 * 내가 만든 스킬과 CLI 에 딸려 온 스킬을 한 목록으로 관리한다. provider 라우트가 설정 → 스킬
 * 화면과 채팅의 스킬 메뉴에 쓴다.
 *
 * 고치는 작업은 모두 방금 다시 훑은 목록에 있는 스킬만 받는다 — 요청에 적힌 경로를 그대로
 * 믿고 파일을 고치지 않는다. 덮어쓰거나 지우기 전에는 원래 것을 백업 폴더에 남긴다.
 */
export function createSkillLibrary(dependencies: SkillLibraryDependencies) {
  const userRoots = (): SkillRoot[] => [
    { provider: 'claude', dir: path.join(getClaudeHomeDirectory(), 'skills') },
    { provider: 'codex', dir: path.join(os.homedir(), '.agents', 'skills') },
    { provider: 'codex', dir: path.join(os.homedir(), '.codex', 'skills') },
  ];

  /** 등록된 프로젝트와 그 상위 폴더들. 홈 폴더와 그 위는 뺀다(홈은 공용 자리다). */
  const listFolders = (): string[] => {
    const home = path.resolve(os.homedir());
    const folders = new Set<string>();
    for (const projectPath of dependencies.readProjectPaths()) {
      let current = path.resolve(projectPath);
      while (current !== home && current !== path.dirname(current) && !home.startsWith(`${current}${path.sep}`)) {
        folders.add(current);
        current = path.dirname(current);
      }
    }
    return [...folders].sort((left, right) => left.localeCompare(right));
  };

  const folderRoots = (folder: string): SkillRoot[] => [
    { provider: 'claude', dir: path.join(folder, '.claude', 'skills'), folder },
    { provider: 'codex', dir: path.join(folder, '.agents', 'skills'), folder },
  ];

  const scan = async (): Promise<Map<string, SkillInstall[]>> => {
    const installsByRealDir = new Map<string, SkillInstall[]>();
    const roots = [...userRoots(), ...listFolders().flatMap(folderRoots)];
    const found = await Promise.all(roots.map(async (root) => {
      const files = await findProviderSkillMarkdownFiles(root.dir);
      return Promise.all(files.map(async (file) => {
        const skillDir = path.dirname(file);
        const isLink = (await lstat(skillDir)).isSymbolicLink();
        return { realDir: await realpath(skillDir), install: { ...root, skillDir, isLink } };
      }));
    }));
    for (const { realDir, install } of found.flat()) {
      installsByRealDir.set(realDir, [...(installsByRealDir.get(realDir) ?? []), install]);
    }
    return installsByRealDir;
  };

  const describe = async (realDir: string, installs: SkillInstall[]): Promise<LibrarySkill | null> => {
    const skillPath = path.join(realDir, SKILL_FILE);
    let definition;
    try {
      definition = await readProviderSkillMarkdownDefinition(skillPath);
    } catch {
      // 머리글이 깨져도 목록에서 사라지면 고칠 수 없다. 폴더 이름으로 보여 준다.
      definition = { name: path.basename(realDir), description: '' };
    }
    const source = installs.find((install) => !install.isLink);
    const inUserRoot = installs.some((install) => !install.folder);
    const everywhere: LibrarySkill['everywhere'] = {};
    for (const install of installs) {
      if (!install.folder) {
        everywhere[install.provider] = source && install.isLink ? 'link' : 'source';
      }
    }
    const folder = source ? source.folder : inUserRoot ? undefined : installs[0].folder;
    return {
      id: realDir,
      name: definition.name,
      description: definition.description,
      origin: folder ? 'folder' : 'user',
      folder,
      path: skillPath,
      editable: Boolean(source),
      providers: SKILL_CLIS.filter((provider) => installs.some((install) => install.provider === provider)),
      everywhere,
    };
  };

  const listBundled = async (provider: SkillCli, known: Map<string, SkillInstall[]>): Promise<LibrarySkill[]> => {
    const skills = await dependencies.readCliSkills(provider, os.homedir());
    const bundled: LibrarySkill[] = [];
    for (const skill of skills) {
      if (skill.path) {
        // `.claude/commands` 의 사용자 명령도 같은 목록에 온다. 스킬만 남긴다.
        if (path.basename(skill.path) !== SKILL_FILE) continue;
        const realDir = await realpath(path.dirname(skill.path)).catch(() => path.dirname(skill.path!));
        if (known.has(realDir)) continue;
      }
      bundled.push({
        id: `${provider}:${skill.name}`,
        name: skill.name,
        description: skill.description,
        origin: 'bundled',
        path: skill.path,
        editable: false,
        providers: [provider],
        everywhere: { [provider]: 'source' },
      });
    }
    return bundled;
  };

  const requireEditable = async (id: string): Promise<{ realDir: string; installs: SkillInstall[]; source: SkillInstall }> => {
    const installs = (await scan()).get(id);
    const source = installs?.find((install) => !install.isLink);
    if (!installs || !source) {
      throw badRequest('고칠 수 있는 스킬이 아니거나 이미 없어졌습니다. 목록을 새로고침해 주세요.', 'SKILL_NOT_EDITABLE', 404);
    }
    return { realDir: id, installs, source };
  };

  const createBackupDir = async (name: string): Promise<string> => {
    const stamp = dependencies.now().toISOString().replace(/[:.]/g, '-');
    const directory = path.join(os.homedir(), '.cloudcli', 'skill-backups', `${stamp}-${name}`);
    await mkdir(directory, { recursive: true });
    return directory;
  };

  const requireFreePath = async (target: string): Promise<void> => {
    if (await exists(target)) {
      throw badRequest(`같은 이름의 스킬이 이미 있습니다: ${target}`, 'SKILL_ALREADY_EXISTS', 409);
    }
  };

  let knownDecisions: EverywhereDecisions = {};
  const readDecisions = (): EverywhereDecisions => {
    const raw = dependencies.readDecisions();
    // 저장소를 잠깐 못 읽어도 빈 값이 온다. 그때 빈 것으로 보면 꺼 둔 스킬이 다시 켜진다.
    if (raw) knownDecisions = JSON.parse(raw) as EverywhereDecisions;
    return { ...knownDecisions };
  };
  const writeDecisions = (next: EverywhereDecisions): void => {
    knownDecisions = next;
    dependencies.writeDecisions(JSON.stringify(next));
  };
  const markDecided = (id: string, providers: readonly SkillCli[]): void => {
    const decisions = readDecisions();
    writeDecisions({ ...decisions, [id]: [...new Set([...(decisions[id] ?? []), ...providers])] });
  };
  const forgetDecision = (id: string): void => {
    const { [id]: _forgotten, ...rest } = readDecisions();
    writeDecisions(rest);
  };

  const linkEverywhere = async (realDir: string, provider: SkillCli): Promise<void> => {
    const root = userRoots().find((candidate) => candidate.provider === provider)!;
    const target = path.join(root.dir, path.basename(realDir));
    await requireFreePath(target);
    await mkdir(root.dir, { recursive: true });
    await symlink(realDir, target, 'dir');
  };

  /**
   * 아직 정하지 않은 내 스킬을 모든 프로젝트에서 쓰게 한다. 이름이 겹치면 있던 것을 두고 건너뛴다.
   * 그 이름이 비면 다음번에 켠다.
   */
  const applyDefaults = async (): Promise<void> => {
    const decisions = readDecisions();
    const installsByRealDir = [...await scan()].sort(([left], [right]) => left.localeCompare(right));
    for (const [realDir, installs] of installsByRealDir) {
      if (!installs.some((install) => !install.isLink)) continue;
      // 워크트리는 원래 프로젝트의 사본이고 곧 지워진다. 여기에 걸면 끊어진 링크가 남는다.
      if (/-worktrees\//.test(realDir)) continue;
      for (const provider of SKILL_CLIS) {
        if (decisions[realDir]?.includes(provider)) continue;
        if (!installs.some((install) => !install.folder && install.provider === provider)) {
          const sameName = userRoots().filter((root) => root.provider === provider).map((root) => path.join(root.dir, path.basename(realDir)));
          if ((await Promise.all(sameName.map(exists))).some(Boolean)) continue;
          await linkEverywhere(realDir, provider);
        }
        markDecided(realDir, [provider]);
      }
    }
  };

  // 화면 여러 곳이 한꺼번에 목록을 물어도 링크는 한 번만 건다.
  let applying: Promise<void> | null = null;
  const ensureDefaults = (): Promise<void> => {
    applying ??= applyDefaults()
      // 링크를 못 걸어도 목록은 보여야 한다.
      .catch((error) => console.warn('[Skills] could not apply the default placement:', error))
      .finally(() => { applying = null; });
    return applying;
  };

  return {
    ensureDefaults,

    /** 설정 화면의 전체 목록. CLI 하나가 답하지 않아도 나머지는 보여 주고 그 이름을 `unavailable` 에 적는다. */
    async list(): Promise<{ skills: LibrarySkill[]; folders: string[]; unavailable: SkillCli[] }> {
      await ensureDefaults();
      const installs = await scan();
      const own = await Promise.all([...installs].map(([realDir, entries]) => describe(realDir, entries)));
      const unavailable: SkillCli[] = [];
      const bundled = await Promise.all(SKILL_CLIS.map(async (provider) => {
        try {
          return await listBundled(provider, installs);
        } catch (error) {
          console.warn(`[Skills] ${provider} did not list its bundled skills:`, error);
          unavailable.push(provider);
          return [];
        }
      }));
      const skills = [...own.filter((skill): skill is LibrarySkill => skill !== null), ...bundled.flat()]
        .sort((left, right) => left.name.localeCompare(right.name));
      return { skills, folders: listFolders(), unavailable };
    },

    /** 채팅의 스킬 메뉴. 그 폴더에서 CLI 가 실제로 쓸 수 있는 것만 준다. 꺼 둔 스킬은 화면이 바로 거른다. */
    async listUsable(provider: LLMProvider, workspacePath: string | undefined): Promise<ProviderSkill[]> {
      if (provider !== 'claude' && provider !== 'codex') {
        return providerSkillsService.listProviderSkills(provider, { workspacePath });
      }
      await ensureDefaults();
      try {
        const skills = await dependencies.readCliSkills(provider, workspacePath || os.homedir());
        return skills
          .filter((skill) => skill.invocable)
          .map((skill) => ({
            provider,
            name: skill.name,
            description: skill.description,
            command: `${provider === 'claude' ? '/' : '$'}${skill.name}`,
            scope: skill.path ? 'user' as const : 'system' as const,
            sourcePath: skill.path ?? '',
          }));
      } catch (error) {
        // CLI 가 없거나 폴더가 사라졌다. 파일에서 찾은 것이라도 보여 준다.
        console.warn(`[Skills] ${provider} did not list its skills, reading folders instead:`, error);
        return providerSkillsService.listProviderSkills(provider, { workspacePath });
      }
    },

    async read(id: string): Promise<{ name: string; description: string; body: string; files: string[] }> {
      await requireEditable(id);
      const content = await readFile(path.join(id, SKILL_FILE), 'utf8');
      let name = path.basename(id);
      let description = '';
      let body = content;
      try {
        const parsed = parseFrontMatter(content);
        name = typeof parsed.data.name === 'string' ? parsed.data.name : name;
        description = typeof parsed.data.description === 'string' ? parsed.data.description : '';
        body = parsed.content.trim();
      } catch {
        // 머리글을 읽지 못하면 원문을 그대로 보여 주어 화면에서 고칠 수 있게 한다.
      }
      const entries = await readdir(id, { recursive: true, withFileTypes: true });
      const files = entries
        .filter((entry) => entry.isFile() && !entry.parentPath.split(path.sep).includes('.git'))
        .map((entry) => path.relative(id, path.join(entry.parentPath, entry.name)))
        .filter((file) => file !== SKILL_FILE && !file.endsWith('.DS_Store'))
        .sort((left, right) => left.localeCompare(right))
        .slice(0, MAX_LISTED_FILES);
      return { name, description, body, files };
    },

    /** 이름이 바뀌면 폴더 이름도 함께 바꾸고, 옛 폴더를 가리키던 링크를 새로 건다. */
    async update(input: { id: string; name: string; description: string; body: string }): Promise<{ id: string }> {
      const { realDir, installs, source } = await requireEditable(input.id);
      const name = parseSkillName(input.name);
      const description = requireDescription(input.description);
      const skillPath = path.join(realDir, SKILL_FILE);
      const previous = await readFile(skillPath, 'utf8');
      let frontMatter: Record<string, unknown> = {};
      try {
        frontMatter = parseFrontMatter(previous).data;
      } catch {
        // 깨진 머리글은 이름과 설명만 있는 새 머리글로 바꾼다. 원문은 백업에 남는다.
      }

      const previousName = typeof frontMatter.name === 'string' ? frontMatter.name : path.basename(realDir);
      const isRenamed = name !== previousName;
      const nextDir = isRenamed ? path.join(path.dirname(realDir), name) : realDir;
      const links = installs.filter((install) => install.isLink);
      const nextLink = (link: SkillInstall) => path.join(link.dir, name);
      if (nextDir !== realDir) {
        // 대소문자만 바꿀 때는 macOS 에서 같은 폴더가 잡히므로 검사를 건너뛴다.
        if (nextDir.toLowerCase() !== realDir.toLowerCase()) await requireFreePath(nextDir);
        for (const link of links) {
          if (nextLink(link).toLowerCase() !== link.skillDir.toLowerCase()) await requireFreePath(nextLink(link));
        }
      }

      const backupDir = await createBackupDir(previousName.replace(/[^\p{L}\p{N}._-]+/gu, '-'));
      await writeFile(path.join(backupDir, SKILL_FILE), previous, 'utf8');
      await writeFile(skillPath, buildSkillMarkdown(frontMatter, name, description, input.body), 'utf8');
      if (nextDir !== realDir) {
        await rename(source.skillDir, path.join(source.dir, name));
        for (const link of links) {
          await unlink(link.skillDir);
          await symlink(nextDir, nextLink(link), 'dir');
        }
        const decided = readDecisions()[realDir];
        forgetDecision(realDir);
        if (decided) markDecided(nextDir, decided);
      }
      return { id: nextDir };
    },

    /**
     * 새 스킬을 만들거나 가져온다. 원본은 한 곳에만 두고, 두 CLI 에서 모두 쓰면 나머지 자리에는
     * 링크를 건다. `folder` 가 없으면 모든 프로젝트에서 쓴다.
     */
    async create(input: {
      entries: ProviderSkillCreateEntry[];
      providers: SkillCli[];
      folder?: string;
    }): Promise<{ ids: string[] }> {
      if (input.providers.length === 0) {
        throw badRequest('이 스킬을 쓸 AI 를 하나 이상 골라 주세요.', 'SKILL_PROVIDER_REQUIRED');
      }
      if (input.folder && !listFolders().includes(path.resolve(input.folder))) {
        throw badRequest('등록된 프로젝트나 그 상위 폴더에만 만들 수 있습니다.', 'SKILL_FOLDER_INVALID');
      }
      const available = input.folder ? folderRoots(path.resolve(input.folder)) : userRoots();
      // 공용 자리의 Codex 폴더는 둘이다. 새로 만들 때는 첫 번째(`~/.agents/skills`)만 쓴다.
      const roots = input.providers.map((provider) => available.find((root) => root.provider === provider)!);

      // 하나라도 잘못됐으면 아무것도 쓰지 않도록 먼저 모두 살핀다.
      const pending = input.entries.map((entry, index) => {
        let parsed;
        try {
          parsed = parseFrontMatter(entry.content);
        } catch {
          throw badRequest('SKILL.md 맨 위의 이름·설명 부분을 읽을 수 없습니다.', 'SKILL_FRONT_MATTER_INVALID');
        }
        const fallbackName = entry.directoryName ?? entry.fileName?.replace(/\.md$/i, '') ?? '';
        const name = parseSkillName(typeof parsed.data.name === 'string' ? parsed.data.name : fallbackName);
        const description = requireDescription(typeof parsed.data.description === 'string' ? parsed.data.description : '');
        const [sourceDir, ...linkDirs] = roots.map((root) => path.join(root.dir, name));
        const files = (entry.files ?? []).map((file) => ({
          target: resolveSkillSupportingFilePath(sourceDir, file.relativePath, index),
          content: file.encoding === 'base64' ? Buffer.from(file.content, 'base64') : file.content,
        }));
        return { content: buildSkillMarkdown(parsed.data, name, description, parsed.content), sourceDir, linkDirs, files };
      });
      const targets = pending.flatMap(({ sourceDir, linkDirs }) => [sourceDir, ...linkDirs]);
      if (new Set(targets).size !== targets.length) {
        throw badRequest('같은 이름의 스킬이 두 번 들어 있습니다.', 'SKILL_ALREADY_EXISTS', 409);
      }
      for (const target of targets) await requireFreePath(target);

      const ids: string[] = [];
      for (const { content, sourceDir, linkDirs, files } of pending) {
        await mkdir(sourceDir, { recursive: true });
        await writeFile(path.join(sourceDir, SKILL_FILE), content, 'utf8');
        for (const file of files) {
          await mkdir(path.dirname(file.target), { recursive: true });
          await writeFile(file.target, file.content);
        }
        const realDir = await realpath(sourceDir);
        for (const linkDir of linkDirs) {
          await mkdir(path.dirname(linkDir), { recursive: true });
          await symlink(realDir, linkDir, 'dir');
        }
        // 쓸 곳과 쓸 AI 를 방금 사용자가 골랐으니 기본값을 덧씌우지 않는다.
        markDecided(realDir, SKILL_CLIS);
        ids.push(realDir);
      }
      return { ids };
    },

    /** 백업 폴더에 통째로 복사해 둔 뒤 링크와 원본을 지운다. */
    async remove(id: string): Promise<{ backupPath: string }> {
      const { realDir, installs } = await requireEditable(id);
      const backupPath = await createBackupDir(path.basename(realDir));
      await cp(realDir, backupPath, { recursive: true });
      for (const install of installs) {
        if (install.isLink) await unlink(install.skillDir);
      }
      await rm(realDir, { recursive: true, force: true });
      forgetDecision(realDir);
      return { backupPath };
    },

    /** 폴더에 있는 스킬을 모든 프로젝트에서 쓰게 하거나 되돌린다. 원본은 옮기지 않고 링크만 건다. */
    async setEverywhere(input: { id: string; provider: SkillCli; enabled: boolean }): Promise<void> {
      const { realDir, installs } = await requireEditable(input.id);
      const placed = installs.filter((install) => !install.folder && install.provider === input.provider);
      if (input.enabled) {
        if (placed.length === 0) await linkEverywhere(realDir, input.provider);
        markDecided(realDir, [input.provider]);
        return;
      }
      if (placed.some((install) => !install.isLink)) {
        throw badRequest('원본이 공용 폴더에 있는 스킬입니다. 쓰지 않으려면 끄거나 삭제해 주세요.', 'SKILL_SOURCE_IS_GLOBAL', 409);
      }
      markDecided(realDir, [input.provider]);
      for (const install of placed) await unlink(install.skillDir);
    },
  };
}

export const skillLibraryService = createSkillLibrary({
  readProjectPaths: () => projectsDb.getProjectPaths().map((project) => project.project_path),
  readCliSkills,
  readDecisions: () => appConfigDb.get('skill_everywhere_decisions'),
  writeDecisions: (value) => appConfigDb.set('skill_everywhere_decisions', value),
  now: () => new Date(),
});
