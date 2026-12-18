import type { AppUpdateChange, AppUpdateStatus } from '@/shared/types.js';

type UpdateStatusDependencies = {
  installMode: 'git' | 'npm';
  /** 디스크에 깔린 `package.json` 의 버전. 업데이트하면 바로 바뀐다. */
  readInstalledVersion(): string | null;
  /** 앱 폴더에서 git 을 돌리고 표준 출력을 돌려준다. 실패하면 throw 한다. */
  runGit(args: string[]): Promise<string>;
  now(): number;
};

/** 저장소를 다시 받아 보는 간격. 화면을 열 때마다 GitHub 에 가지 않게 한다. */
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
/** 미리 보여 줄 커밋 수. 오래 업데이트하지 않았어도 화면이 넘치지 않게 한다. */
const MAX_CHANGES = 30;
const MAX_DETAILS_PER_CHANGE = 5;
const FIELD_SEPARATOR = '\u001f';
const RECORD_SEPARATOR = '\u001e';

/** 숫자 버전 비교. a 가 크면 양수. */
export function compareVersions(a: string, b: string): number {
  const left = a.split('.').map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** 버전만 올린 커밋은 바뀐 내용이 아니라 빼고 보여 준다. */
const isReleaseCommit = (subject: string): boolean => /^chore\(release\)/i.test(subject);

/**
 * 커밋 본문의 `- ` 항목들. 본문은 100자에서 줄을 바꾸므로, 들여 쓴 다음 줄은 앞 항목에 붙인다.
 */
function readBulletLines(body: string): string[] {
  const bullets: string[] = [];
  let continuing = false;
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('- ')) {
      bullets.push(trimmed.slice(2).trim());
      continuing = true;
    } else if (continuing && trimmed && /^\s/.test(line)) {
      bullets[bullets.length - 1] += ` ${trimmed}`;
    } else {
      continuing = false;
    }
  }
  return bullets;
}

/** `git log` 출력에서 커밋을 읽는다. 본문은 `- ` 로 시작하는 줄만 짧은 설명으로 남긴다. */
export function parseChanges(output: string): AppUpdateChange[] {
  const changes: AppUpdateChange[] = [];
  for (const record of output.split(RECORD_SEPARATOR)) {
    const [hash, subject, date, body = ''] = record.replace(/^\s+/, '').split(FIELD_SEPARATOR);
    if (!hash || !subject || isReleaseCommit(subject)) continue;
    const details = readBulletLines(body).slice(0, MAX_DETAILS_PER_CHANGE);
    changes.push({ hash, subject: subject.trim(), date: (date ?? '').trim(), details });
    if (changes.length >= MAX_CHANGES) break;
  }
  return changes;
}

/**
 * 설정의 업데이트 탭이 쓰는 "새 버전이 있는가".
 *
 * 이 포크는 GitHub 릴리스를 만들지 않고 main 에 버전 커밋을 올린다. 그래서 릴리스 API 대신
 * `origin/main` 을 받아 그쪽 `package.json` 버전과 그 사이의 커밋을 읽는다.
 */
export function createUpdateStatusService(dependencies: UpdateStatusDependencies) {
  let cached: AppUpdateStatus | null = null;
  let cachedAt = 0;
  let inFlight: Promise<AppUpdateStatus> | null = null;

  const check = async (): Promise<AppUpdateStatus> => {
    const installedVersion = dependencies.readInstalledVersion();
    const base: AppUpdateStatus = {
      supported: dependencies.installMode === 'git',
      installedVersion,
      latestVersion: null,
      updateAvailable: false,
      behindCount: 0,
      changes: [],
      checkedAt: new Date(dependencies.now()).toISOString(),
      error: null,
    };
    if (!base.supported) {
      return base;
    }

    try {
      await dependencies.runGit(['fetch', '--quiet', 'origin', 'main']);
      const remotePackage = JSON.parse(await dependencies.runGit(['show', 'origin/main:package.json'])) as {
        version?: unknown;
      };
      const latestVersion = typeof remotePackage.version === 'string' ? remotePackage.version : null;
      const behindCount = Number.parseInt(
        (await dependencies.runGit(['rev-list', '--count', 'HEAD..origin/main'])).trim(),
        10,
      ) || 0;
      const updateAvailable = Boolean(
        latestVersion && installedVersion && compareVersions(latestVersion, installedVersion) > 0,
      );
      const changes = updateAvailable
        ? parseChanges(await dependencies.runGit([
          'log',
          '--no-merges',
          `--format=%h${FIELD_SEPARATOR}%s${FIELD_SEPARATOR}%cI${FIELD_SEPARATOR}%b${RECORD_SEPARATOR}`,
          'HEAD..origin/main',
        ]))
        : [];
      return { ...base, latestVersion, updateAvailable, behindCount, changes };
    } catch (error) {
      return { ...base, error: error instanceof Error ? error.message : String(error) };
    }
  };

  return {
    /** 최근에 본 결과가 있으면 그것을, `refresh` 면 저장소를 다시 받아 본다. */
    async readStatus(options: { refresh?: boolean } = {}): Promise<AppUpdateStatus> {
      const isFresh = cached !== null && dependencies.now() - cachedAt < CHECK_INTERVAL_MS;
      if (isFresh && !options.refresh && cached) {
        return cached;
      }
      inFlight ??= check()
        .then((status) => {
          cached = status;
          cachedAt = dependencies.now();
          return status;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}
