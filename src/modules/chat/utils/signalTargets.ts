import type { SignalTarget } from '@/shared/types';

/** 고르는 목록에 한 번에 보이는 대화 수. */
const MAX_TARGET_RESULTS = 8;

/** 받을 대화를 "프로젝트 · 제목" 으로 적는다. */
export function describeTarget(target: SignalTarget): string {
  return [target.projectLabel, target.title || '(untitled)'].filter(Boolean).join(' · ');
}

function matchesTarget(target: SignalTarget, query: string): boolean {
  const wanted = query.trim().toLowerCase().replace(/^[@#]/u, '');
  if (!wanted) return true;
  return target.title.toLowerCase().includes(wanted)
    || target.projectName.toLowerCase().includes(wanted)
    || target.projectLabel.toLowerCase().includes(wanted)
    || target.shortId.includes(wanted);
}

/** 지금 대화를 뺀 받을 대화 목록. 같은 프로젝트의 대화를 먼저 보인다. */
export function filterSignalTargets(targets: SignalTarget[], sourceSessionId: string | null | undefined, query: string): SignalTarget[] {
  const sourceProject = targets.find((candidate) => candidate.sessionId === sourceSessionId)?.projectPath ?? null;
  return targets
    .filter((candidate) => candidate.sessionId !== sourceSessionId && candidate.title && matchesTarget(candidate, query))
    .sort((a, b) => Number(b.projectPath === sourceProject) - Number(a.projectPath === sourceProject) || a.title.localeCompare(b.title))
    .slice(0, MAX_TARGET_RESULTS);
}
