import type { ProviderSkillCreateEntryPayload } from '@/shared/types';

type QueuedSkillSourceFile = {
  file: File;
  relativePath: string;
};

/** 올리려고 고른 스킬 하나. SKILL.md 파일 하나이거나 폴더 전체다. */
export type QueuedSkillFile = {
  id: string;
  name: string;
  size: number;
  kind: 'markdown' | 'folder';
  skillFile: File;
  files: QueuedSkillSourceFile[];
};

export const MAX_SKILL_FOLDER_FILES = 500;
const MAX_SKILL_FOLDER_BYTES = 30 * 1024 * 1024;

export const getBrowserRelativePath = (file: File): string => {
  const fileWithRelativePath = file as File & {
    path?: string;
    webkitRelativePath?: string;
  };
  return (
    fileWithRelativePath.webkitRelativePath
    || fileWithRelativePath.path
    || file.name
  )
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '');
};

const getParentPath = (filePath: string): string => {
  const separatorIndex = filePath.lastIndexOf('/');
  return separatorIndex >= 0 ? filePath.slice(0, separatorIndex) : '';
};

const getBaseName = (filePath: string): string => {
  const segments = filePath.split('/').filter(Boolean);
  return segments.at(-1) || 'skill';
};

const readFileAsBase64 = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const result = typeof reader.result === 'string' ? reader.result : '';
    const separatorIndex = result.indexOf(',');
    resolve(separatorIndex >= 0 ? result.slice(separatorIndex + 1) : result);
  };
  reader.onerror = () => reject(reader.error ?? new Error(`Failed to read ${file.name}`));
  reader.readAsDataURL(file);
});

/** 고른 파일들에서 SKILL.md 가 있는 폴더마다 하나씩 묶는다. */
export const buildQueuedSkillFolders = (selectedFiles: File[], t: (key: string, options?: Record<string, unknown>) => string): QueuedSkillFile[] => {
  if (selectedFiles.length > MAX_SKILL_FOLDER_FILES) {
    throw new Error(t('skillsPage.errors.tooManyFiles', { max: MAX_SKILL_FOLDER_FILES }));
  }

  const totalSize = selectedFiles.reduce((size, file) => size + file.size, 0);
  if (totalSize > MAX_SKILL_FOLDER_BYTES) {
    throw new Error(t('skillsPage.errors.tooLarge'));
  }

  const files = selectedFiles.map((file) => ({
    file,
    relativePath: getBrowserRelativePath(file),
  }));
  const skillRoots = files
    .filter(({ relativePath }) => getBaseName(relativePath).toLowerCase() === 'skill.md')
    .map(({ relativePath }) => getParentPath(relativePath))
    .sort((left, right) => right.length - left.length);

  if (skillRoots.length === 0) {
    throw new Error(t('skillsPage.errors.noSkillMd'));
  }

  return skillRoots.map((skillRoot) => {
    const skillFiles = files.filter(({ relativePath }) => {
      const owningRoot = skillRoots.find((candidateRoot) => {
        const normalizedRelativePath = relativePath.toLowerCase();
        const normalizedSkillPath = `${candidateRoot}/skill.md`.toLowerCase();
        return normalizedRelativePath === normalizedSkillPath
          || relativePath.startsWith(`${candidateRoot}/`);
      });
      return owningRoot === skillRoot;
    });
    const skillSourceFile = skillFiles.find(
      ({ relativePath }) => (
        relativePath.toLowerCase() === `${skillRoot}/skill.md`.toLowerCase()
      ),
    );
    if (!skillSourceFile) {
      throw new Error(t('skillsPage.errors.couldNotReadSkillMd', { folder: getBaseName(skillRoot) }));
    }

    return {
      id: `folder:${skillRoot}:${skillFiles.map(({ file }) => file.lastModified).join(':')}`,
      name: getBaseName(skillRoot),
      size: skillFiles.reduce((size, { file }) => size + file.size, 0),
      kind: 'folder' as const,
      skillFile: skillSourceFile.file,
      files: skillFiles.map(({ file, relativePath }) => ({
        file,
        relativePath: skillRoot ? relativePath.slice(skillRoot.length + 1) : relativePath,
      })),
    };
  });
};

/** 고른 파일의 내용을 읽어 서버에 보낼 모양으로 바꾼다. ProviderSkills 와 SkillEditorDialog 가 쓴다. */
export const readQueuedSkillEntries = async (queuedFiles: QueuedSkillFile[]): Promise<ProviderSkillCreateEntryPayload[]> => {
  return Promise.all<ProviderSkillCreateEntryPayload>(queuedFiles.map(async (queuedFile) => ({
    fileName: queuedFile.kind === 'folder' ? `${queuedFile.name}.md` : queuedFile.name,
    directoryName: queuedFile.kind === 'folder' ? queuedFile.name : undefined,
    content: await queuedFile.skillFile.text(),
    files: queuedFile.kind === 'folder'
      ? await Promise.all(
        queuedFile.files
          .filter(({ relativePath }) => relativePath.toLowerCase() !== 'skill.md')
          .map(async ({ file, relativePath }) => ({
            relativePath,
            content: await readFileAsBase64(file),
            encoding: 'base64' as const,
          })),
      )
      : undefined,
  })));
};
