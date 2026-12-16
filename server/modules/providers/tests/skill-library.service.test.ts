import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createSkillLibrary } from '@/modules/providers/services/skill-library.service.js';
import type { CliSkill } from '@/modules/providers/services/cli-skills.service.js';

delete process.env.CLAUDE_CONFIG_DIR;

const markdown = (name: string, extra = '') => `---\nname: ${name}\ndescription: ${name} 설명\n${extra}---\n\n본문\n`;

const entry = (name: string) => ({ content: markdown(name) });

type Fixture = {
  home: string;
  project: string;
  /** 등록된 프로젝트들. 처음에는 project 하나다. */
  projects: string[];
  library: ReturnType<typeof createSkillLibrary>;
  write: (dir: string, name: string, extra?: string) => Promise<string>;
  cli: Record<'claude' | 'codex', CliSkill[] | Error>;
};

/** 홈 아래 `work/app` 프로젝트 하나가 등록된 임시 환경. */
async function withLibrary(run: (fixture: Fixture) => Promise<void>): Promise<void> {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'skill-library-')));
  const originalHomedir = os.homedir;
  (os as { homedir: () => string }).homedir = () => home;
  const project = path.join(home, 'work', 'app');
  await fs.mkdir(project, { recursive: true });
  const cli: Fixture['cli'] = { claude: [], codex: [] };
  const projects = [project];
  let decisions: string | null = null;
  const library = createSkillLibrary({
    readDecisions: () => decisions,
    writeDecisions: (value) => { decisions = value; },
    readProjectPaths: () => projects,
    readCliSkills: async (provider) => {
      const skills = cli[provider];
      if (skills instanceof Error) throw skills;
      return skills;
    },
    now: () => new Date('2026-12-16T00:00:00Z'),
  });
  const write = async (dir: string, name: string, extra?: string) => {
    const skillDir = path.join(dir, name);
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), markdown(name, extra));
    return skillDir;
  };
  try {
    await run({ home, project, projects, library, write, cli });
  } finally {
    (os as { homedir: () => string }).homedir = originalHomedir;
    await fs.rm(home, { recursive: true, force: true });
  }
}

const isLinkTo = async (link: string, target: string) => (
  (await fs.lstat(link)).isSymbolicLink() && (await fs.realpath(link)) === target
);
const isGone = (target: string) => assert.rejects(fs.lstat(target), { code: 'ENOENT' });

test('상위 폴더의 스킬까지 찾고, 링크로 이어진 것은 한 줄로 합친다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, library, write, cli }) => {
    const shared = await write(path.join(home, 'work', '.claude', 'skills'), 'forge');
    await fs.mkdir(path.join(home, 'work', '.agents', 'skills'), { recursive: true });
    await fs.symlink(shared, path.join(home, 'work', '.agents', 'skills', 'forge'));
    const mine = await write(path.join(home, '.claude', 'skills'), 'mine');
    cli.claude = [
      { name: 'mine', description: '', path: path.join(mine, 'SKILL.md'), invocable: true },
      { name: 'code-review', description: '검토', invocable: true },
      { name: 'old-command', description: '', path: path.join(home, '.claude', 'commands', 'old-command.md'), invocable: true },
    ];
    cli.codex = new Error('codex 없음');

    const { skills, folders, unavailable } = await library.list();

    assert.deepEqual(skills.map((skill) => skill.name), ['code-review', 'forge', 'mine']);
    const [bundled, forge, own] = skills;
    assert.deepEqual([bundled.origin, bundled.editable], ['bundled', false]);
    assert.deepEqual([forge.origin, forge.folder, forge.providers], ['folder', path.join(home, 'work'), ['claude', 'codex']]);
    assert.deepEqual(forge.everywhere, { claude: 'link', codex: 'link' }, '정하지 않은 스킬은 기본으로 모두 켠다');
    assert.deepEqual([own.origin, own.editable, own.everywhere], ['user', true, { claude: 'source', codex: 'link' }]);
    assert.ok(!folders.includes(home), '홈 폴더는 프로젝트 폴더로 치지 않는다');
    assert.deepEqual(unavailable, ['codex']);
  });
});

test('다른 앱이 관리하는 스킬(링크만 있는 것)은 고치거나 지울 수 없다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, library, write }) => {
    const outside = await write(path.join(home, 'Some.app', 'skills'), 'ego');
    await fs.mkdir(path.join(home, '.claude', 'skills'), { recursive: true });
    await fs.symlink(outside, path.join(home, '.claude', 'skills', 'ego'));

    const { skills } = await library.list();
    assert.equal(skills[0].editable, false);
    await assert.rejects(library.remove(outside), { code: 'SKILL_NOT_EDITABLE' });
    await assert.rejects(library.update({ id: outside, name: 'x', description: 'x', body: '' }), { code: 'SKILL_NOT_EDITABLE' });
    await fs.access(path.join(outside, 'SKILL.md'));
  });
});

test('이름을 바꾸면 폴더와 링크도 따라가고, 다른 머리글은 남으며, 원래 글은 백업된다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, library, write }) => {
    const source = await write(path.join(home, 'work', '.claude', 'skills'), 'before', 'allowed-tools: Read\n');
    await library.setEverywhere({ id: source, provider: 'codex', enabled: true });

    const { id } = await library.update({ id: source, name: 'after', description: '새 설명: 콜론도 된다', body: '새 본문' });

    assert.equal(id, path.join(home, 'work', '.claude', 'skills', 'after'));
    await isGone(source);
    await isGone(path.join(home, '.agents', 'skills', 'before'));
    assert.ok(await isLinkTo(path.join(home, '.agents', 'skills', 'after'), id));
    assert.deepEqual(await library.read(id), { name: 'after', description: '새 설명: 콜론도 된다', body: '새 본문', files: [] });
    assert.match(await fs.readFile(path.join(id, 'SKILL.md'), 'utf8'), /allowed-tools: Read/);
    const backups = path.join(home, '.cloudcli', 'skill-backups');
    const [backup] = await fs.readdir(backups);
    assert.equal(await fs.readFile(path.join(backups, backup, 'SKILL.md'), 'utf8'), markdown('before', 'allowed-tools: Read\n'));
  });
});

test('같은 이름이 있으면 덮어쓰지 않는다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, library, write }) => {
    const root = path.join(home, '.claude', 'skills');
    const one = await write(root, 'one');
    await write(root, 'two');
    await assert.rejects(library.update({ id: one, name: 'two', description: 'x', body: '' }), { code: 'SKILL_ALREADY_EXISTS' });
    await assert.rejects(library.create({ entries: [entry('new'), entry('two')], providers: ['claude'] }), { code: 'SKILL_ALREADY_EXISTS' });
    await isGone(path.join(root, 'new'));
    assert.equal((await library.read(one)).name, 'one');
  });
});

test('두 AI 에서 쓰는 스킬은 원본 하나와 링크로 만든다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, project, library }) => {
    const { ids: [id] } = await library.create({
      entries: [{ ...entry('both'), files: [{ relativePath: 'scripts/run.sh', content: 'echo', encoding: 'utf8' }] }],
      providers: ['claude', 'codex'],
    });
    assert.equal(id, path.join(home, '.claude', 'skills', 'both'));
    assert.ok(await isLinkTo(path.join(home, '.agents', 'skills', 'both'), id));
    assert.deepEqual((await library.read(id)).files, ['scripts/run.sh']);

    const { ids: [local] } = await library.create({ entries: [entry('local')], providers: ['codex'], folder: project });
    assert.equal(local, path.join(project, '.agents', 'skills', 'local'));
  });
});

test('스킬 폴더 밖이나 등록되지 않은 폴더에는 쓰지 않는다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, library }) => {
    const create = (overrides: object) => library.create({ entries: [entry('x')], providers: ['claude'], ...overrides });
    await assert.rejects(create({ folder: '/etc' }), { code: 'SKILL_FOLDER_INVALID' });
    await assert.rejects(create({ folder: home }), { code: 'SKILL_FOLDER_INVALID' });
    await assert.rejects(create({ entries: [entry('../evil')] }), { code: 'SKILL_NAME_INVALID' });
    await assert.rejects(
      create({ entries: [{ ...entry('x'), files: [{ relativePath: '../evil', content: '', encoding: 'utf8' }] }] }),
      { code: 'PROVIDER_SKILL_FILE_PATH_INVALID' },
    );
    await isGone(path.join(home, '.claude', 'skills', 'x'));
  });
});

test('모든 프로젝트에서 쓰기는 링크만 걸고 풀며, 공용 폴더의 원본은 풀지 않는다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, library, write }) => {
    const source = await write(path.join(home, 'work', '.claude', 'skills'), 'forge');
    const link = path.join(home, '.claude', 'skills', 'forge');
    await library.setEverywhere({ id: source, provider: 'claude', enabled: true });
    assert.ok(await isLinkTo(link, source));
    assert.equal((await library.list()).skills[0].everywhere.claude, 'link');
    await library.setEverywhere({ id: source, provider: 'claude', enabled: false });
    await isGone(link);
    await fs.access(path.join(source, 'SKILL.md'));

    const mine = await write(path.join(home, '.claude', 'skills'), 'mine');
    await assert.rejects(library.setEverywhere({ id: mine, provider: 'claude', enabled: false }), { code: 'SKILL_SOURCE_IS_GLOBAL' });
  });
});

test('기본으로 켜되, 사용자가 끈 것과 폴더를 골라 만든 것은 그대로 둔다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, project, library, write }) => {
    const source = await write(path.join(home, 'work', '.claude', 'skills'), 'forge');
    const [claudeLink, codexLink] = ['.claude', '.agents'].map((dir) => path.join(home, dir, 'skills', 'forge'));
    // 채팅의 스킬 메뉴만 열어도 켜진다. 동시에 물어도 한 번만 건다.
    await Promise.all([library.listUsable('claude', project), library.listUsable('codex', project), library.list()]);
    assert.ok(await isLinkTo(claudeLink, source));
    assert.ok(await isLinkTo(codexLink, source));

    await library.setEverywhere({ id: source, provider: 'codex', enabled: false });
    await library.list();
    await isGone(codexLink);
    assert.ok(await isLinkTo(claudeLink, source));
    // 이름을 바꿔도 끈 것은 꺼진 채다.
    await library.update({ id: source, name: 'renamed', description: 'x', body: '' });
    await library.list();
    await isGone(path.join(home, '.agents', 'skills', 'renamed'));

    await library.create({ entries: [entry('local')], providers: ['claude'], folder: project });
    const local = (await library.list()).skills.find((skill) => skill.name === 'local');
    assert.deepEqual(local?.everywhere, {});
  });
});

test('기본으로 켤 때 이름이 겹치면 있던 것을 두고, 워크트리의 사본은 건너뛴다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, projects, library, write }) => {
    const worktree = path.join(home, 'work', 'app-worktrees', 'fix');
    projects.push(worktree);
    await write(path.join(worktree, '.claude', 'skills'), 'copied');
    const mine = await write(path.join(home, '.claude', 'skills'), 'same');
    const other = await write(path.join(home, 'work', 'app', '.claude', 'skills'), 'same');
    await library.ensureDefaults();
    assert.equal((await fs.lstat(mine)).isSymbolicLink(), false);
    assert.ok(await isLinkTo(path.join(home, '.agents', 'skills', 'same'), mine));
    await isGone(path.join(home, '.claude', 'skills', 'copied'));
    assert.deepEqual((await library.list()).skills.find((skill) => skill.id === other)?.everywhere, {});
  });
});

test('지우면 링크까지 없어지고 통째로 백업된다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, library }) => {
    const { ids: [id] } = await library.create({
      entries: [{ ...entry('gone'), files: [{ relativePath: 'notes.md', content: '메모', encoding: 'utf8' }] }],
      providers: ['claude', 'codex'],
    });
    const { backupPath } = await library.remove(id);
    await isGone(id);
    await isGone(path.join(home, '.agents', 'skills', 'gone'));
    assert.equal(await fs.readFile(path.join(backupPath, 'notes.md'), 'utf8'), '메모');
    assert.deepEqual((await library.list()).skills, []);
  });
});

test('채팅 메뉴에는 부를 수 있는 스킬만 나오고, CLI 가 답하지 않으면 폴더에서 찾는다', { concurrency: false }, async () => {
  await withLibrary(async ({ home, project, library, write, cli }) => {
    cli.claude = [
      { name: 'code-review', description: '', invocable: true },
      { name: 'internal', description: '', invocable: false },
    ];
    assert.deepEqual((await library.listUsable('claude', project)).map((skill) => skill.command), ['/code-review']);
    cli.claude = new Error('CLI 없음');
    await write(path.join(home, '.claude', 'skills'), 'mine');
    assert.deepEqual((await library.listUsable('claude', project)).map((skill) => skill.command), ['/mine']);
  });
});
