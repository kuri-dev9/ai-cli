/**
 * Claude 실행이 정말 끝났는지 가린다.
 *
 * CLI 는 턴마다 `result` 를 내는데, `result` 가 왔다고 일이 끝난 것은 아니다.
 * 그대로 "끝남"으로 알리면 일하는 중인데 화면의 "작업중" 표시와 중지 버튼이
 * 사라지고, 그 사이 보낸 글이 돌고 있는 일을 밀어낸다. 그런 경우가 셋이다.
 *
 * 1. 하위 에이전트가 돌던 대화를 끊었다가 다시 열면, 보낸 글보다 먼저 "작업이
 *    멈췄다"는 알림 턴이 빈 `result` 를 낸다.
 * 2. 하위 에이전트를 띄워 두고 모델이 자기 말을 마치면, 에이전트가 일하는 중에
 *    `result` 가 온다.
 * 3. 작업 보고가 여럿 쌓이면 앞의 것은 빈 `result` 로 지나가고 마지막 것에서
 *    모델이 답을 쓴다.
 *
 * 백그라운드 셸은 기다리지 않는다. 개발 서버처럼 끝나지 않는 것이 많다.
 */

type SdkMessage = {
  type?: string;
  subtype?: string;
  parent_tool_use_id?: string | null;
  origin?: { kind?: string };
  num_turns?: number;
  tasks?: Array<{ task_type?: string; ambient?: boolean }>;
};

type ClaudeTurnTrackerOptions = {
  /** 할 일이 남지 않았다. `wasOpen` 이 거짓이면 이미 끝났다고 알린 뒤라 정리만 하면 된다. */
  onSettled: (wasOpen: boolean) => void;
  /** 끝났다고 알린 뒤에 모델이 다시 말을 시작했다. */
  onReopened: () => void;
  /** 빈 `result` 뒤에 이어지는 턴이 없는지 기다리는 시간. */
  settleDelayMs?: number;
  /** 새 턴이 빈 턴이 아닌지 기다리는 시간. 빈 턴은 시작하자마자 끝난다. */
  reopenDelayMs?: number;
};

/** 일하는 동안 실행을 끝난 것으로 보지 않을 백그라운드 작업. */
const AWAITED_TASK_TYPES = new Set(['local_agent', 'local_workflow']);

/** claude-runtime 이 실행마다 하나씩 만든다. */
export function createClaudeTurnTracker({
  onSettled,
  onReopened,
  settleDelayMs = 1500,
  reopenDelayMs = 300,
}: ClaudeTurnTrackerOptions) {
  // 화면에 "작업중"으로 보이고 있는지.
  let open = true;
  // 이번에 보낸 글의 턴이 끝났는지.
  let promptTurnSettled = false;
  // 모델의 턴이 돌고 있지 않은지.
  let modelIdle = false;
  let awaitedTasks = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancelTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const later = (action: () => void, delayMs: number) => {
    cancelTimer();
    timer = setTimeout(() => {
      timer = null;
      action();
    }, delayMs);
    timer.unref?.();
  };
  const settle = () => {
    cancelTimer();
    const wasOpen = open;
    open = false;
    onSettled(wasOpen);
  };
  const reopen = () => {
    cancelTimer();
    open = true;
    onReopened();
  };

  const observeResult = (message: SdkMessage) => {
    cancelTimer();
    const fromNotification = message.origin?.kind === 'task-notification';
    // 보낸 글의 턴은 아직 시작하지 않았다.
    if (!promptTurnSettled && fromNotification) return;
    promptTurnSettled = true;
    modelIdle = true;
    if (awaitedTasks > 0) return;
    if (fromNotification && message.num_turns === 0) {
      later(settle, settleDelayMs);
    } else {
      settle();
    }
  };

  return {
    /** 화면에 끝났다고 알리지 않은 상태인지. */
    isOpen: () => open,

    /** SDK 메시지를 온 차례대로 넘긴다. */
    observe(message: SdkMessage): void {
      if (message.type === 'result') {
        observeResult(message);
        return;
      }

      if (message.type === 'system' && message.subtype === 'background_tasks_changed') {
        awaitedTasks = (message.tasks ?? [])
          .filter((task) => !task.ambient && AWAITED_TASK_TYPES.has(task.task_type ?? '')).length;
        // 보통은 보고를 받은 모델의 턴이 곧 이어진다. 보고 없이 사라진 작업만 여기서 끝난다.
        if (awaitedTasks === 0 && modelIdle && open) later(settle, settleDelayMs);
        return;
      }

      // 턴은 언제나 `init` 으로 시작한다. 느린 모델은 첫 글자까지 몇 분이 걸리므로
      // 답이 나오기를 기다리지 않고 여기서 다시 연다.
      if (message.type === 'system' && message.subtype === 'init') {
        modelIdle = false;
        cancelTimer();
        if (!open) later(reopen, reopenDelayMs);
        return;
      }

      if (message.type === 'assistant' && !message.parent_tool_use_id) {
        modelIdle = false;
        if (open) cancelTimer();
        else reopen();
      }
    },

    /** 스트림이 끝났다. 남은 예약을 지운다. */
    dispose: cancelTimer,
  };
}
