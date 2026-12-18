import type { ProjectSession, SessionWithProvider } from '@/shared/types';

type TreeNode = {
  session: SessionWithProvider;
  parentId: string | null;
  children: TreeNode[];
  /** 최근순 목록에서의 자리. 조상 정보로만 들어온 행은 Infinity 로 시작한다. */
  rank: number;
  /** 고정 목록에서의 자리(최근 고정이 0). 고정 안 된 행은 Infinity. */
  pinRank: number;
};

/** 트리 한 줄. SidebarProjectSessions 가 들여쓰기·연결선·접기 단추를 그리는 데 쓴다. */
type ProjectSessionTreeRow = {
  session: SessionWithProvider;
  parentId: string | null;
  /** 0 이 뿌리. */
  depth: number;
  hasChildren: boolean;
  isLastSibling: boolean;
  /** 이 줄이 속한 가족(뿌리)의 id. "최근 5개" 를 가족 단위로 셀 때 쓴다. */
  rootId: string;
};

/**
 * 프로젝트의 최근순 세션 목록을 포크 트리로 바꾼다. SidebarProjectSessions 만 쓴다.
 *
 * - 부모가 늘 자식보다 먼저 온다. 한 가족의 자리는 그 가족에서 가장 최근 대화가 정한다.
 * - 페이지에 없는 부모는 `forkAncestors` 로 채운다. 페이지에 실제로 있는 행이 조상
 *   정보보다 우선한다. 조상 정보는 가장 최근 행이 든 것을 쓴다(이름이 더 새롭다).
 * - provider 가 다른 부모에는 붙이지 않는다. `hiddenIds`(룸에 접힌 참가자 등)는 조상
 *   정보로 되살리지 않는다.
 * - 고정은 가족 전체를 위로 올린다. 뿌리 순서만 바꾸고 부모·자식 관계는 그대로다.
 * - 메타데이터가 꼬여 순환이 있어도 간선 하나를 끊어 모든 대화를 남긴다.
 */
export function buildProjectSessionTree(
  sessions: SessionWithProvider[],
  projectId: string,
  pinnedIds: readonly string[] = [],
  hiddenIds: ReadonlySet<string> = new Set<string>(),
): ProjectSessionTreeRow[] {
  const pinRanks = new Map(pinnedIds.map((id, rank) => [id, rank]));
  const nodes = new Map<string, TreeNode>();
  sessions.forEach((session, rank) => {
    if (!nodes.has(session.id)) {
      nodes.set(session.id, { session, parentId: null, children: [], rank, pinRank: pinRanks.get(session.id) ?? Infinity });
    }
  });

  const hints = new Map<string, ProjectSession>();
  for (const session of sessions) {
    for (const ancestor of session.forkAncestors ?? []) {
      if (!hints.has(ancestor.id)) hints.set(ancestor.id, ancestor);
    }
  }

  // 페이지에 없는 부모를 조상 정보로 채운다. 이미 있는 노드에서 멈춘다 — 그 노드는
  // 제 차례에 스스로 거슬러 올라가므로, 다시 걸으면 깊은 트리에서 제곱으로 느려진다.
  for (const session of sessions) {
    let child = session;
    const visited = new Set([child.id]);
    while (child.forkedFromSessionId && !visited.has(child.forkedFromSessionId)) {
      const parentId = child.forkedFromSessionId;
      visited.add(parentId);
      if (nodes.has(parentId) || hiddenIds.has(parentId)) break;
      const hint = hints.get(parentId);
      if (!hint) break;
      const parent: SessionWithProvider = {
        ...hint,
        __provider: hint.__provider ?? hint.provider ?? session.__provider,
        __projectId: projectId,
      };
      if (parent.__provider !== session.__provider) break;
      nodes.set(parentId, { session: parent, parentId: null, children: [], rank: Infinity, pinRank: pinRanks.get(parentId) ?? Infinity });
      child = parent;
    }
  }

  for (const node of nodes.values()) {
    const parent = nodes.get(node.session.forkedFromSessionId ?? '');
    if (parent && parent !== node && parent.session.__provider === node.session.__provider) {
      node.parentId = parent.session.id;
    }
  }

  // 순환마다 간선 하나를 끊는다. 재귀 없이, 어떤 대화도 빠뜨리지 않는다.
  const checked = new Set<string>();
  for (const node of nodes.values()) {
    const path = new Set<string>();
    let current: TreeNode | undefined = node;
    while (current && !checked.has(current.session.id)) {
      path.add(current.session.id);
      if (current.parentId && path.has(current.parentId)) {
        current.parentId = null;
        break;
      }
      current = current.parentId ? nodes.get(current.parentId) : undefined;
    }
    for (const id of path) checked.add(id);
  }

  const roots: TreeNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  // 뒤에서부터(자식 먼저) 훑어 각 가족이 가장 최근 대화와 가장 최근 고정의 자리를 갖게 한다.
  const pending = [...roots];
  const traversal: TreeNode[] = [];
  while (pending.length) {
    const node = pending.pop()!;
    traversal.push(node);
    pending.push(...node.children);
  }
  for (let index = traversal.length - 1; index >= 0; index -= 1) {
    const node = traversal[index];
    if (node.parentId) {
      const parent = nodes.get(node.parentId)!;
      parent.rank = Math.min(parent.rank, node.rank);
      parent.pinRank = Math.min(parent.pinRank, node.pinRank);
    }
    node.children.sort((a, b) => a.rank - b.rank);
  }
  roots.sort((a, b) => (a.pinRank !== b.pinRank ? a.pinRank - b.pinRank : a.rank - b.rank));

  const rows: ProjectSessionTreeRow[] = [];
  const stack = roots
    .map((node, index) => ({ node, depth: 0, isLastSibling: index === roots.length - 1, rootId: node.session.id }))
    .reverse();
  while (stack.length) {
    const { node, depth, isLastSibling, rootId } = stack.pop()!;
    rows.push({ session: node.session, parentId: node.parentId, depth, hasChildren: node.children.length > 0, isLastSibling, rootId });
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: node.children[index], depth: depth + 1, isLastSibling: index === node.children.length - 1, rootId });
    }
  }
  return rows;
}
