import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';

/**
 * 앱의 모든 마크다운 화면이 함께 쓰는 기본 remark 플러그인.
 *
 * - 물결표 하나(`~`)는 취소선으로 보지 않는다. 한국어는 범위를 `95~97%`, `3~5초` 처럼
 *   물결표로 써서, 한 문단에 두 번 나오면 그 사이가 통째로 그어졌다. 취소선은 `~~` 만.
 * - CJK 친화 강조(`remark-cjk-friendly`): `**"한국어"**로` 처럼 닫는 기호 바로 뒤에 조사가
 *   붙어도 굵게가 닫힌다. CommonMark 규칙만으로는 `**` 가 글자 그대로 남았다.
 *
 * 화면마다 따로 적으면 한 곳만 고쳐지고 나머지는 그대로 깨진다 — 여기 한 곳에서 정한다.
 */
export const baseRemarkPlugins = [[remarkGfm, { singleTilde: false }], remarkCjkFriendly] as const;
