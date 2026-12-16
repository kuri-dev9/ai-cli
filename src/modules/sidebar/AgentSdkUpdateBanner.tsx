import { useState } from 'react';
import type { TFunction } from 'i18next';

import { UpdateNotice } from '@/modules/sidebar/UpdateNotice';
import { api, readApiJson } from '@/shared/api';
import type { AgentSdkUpdate } from '@/shared/types';

/** 패키지 이름 대신 보여줄 이름. Codex 는 실행 파일과 SDK 두 패키지가 함께 오른다. */
const AGENT_SDK_LABELS: Record<string, string> = {
  '@openai/codex': 'Codex',
  '@openai/codex-sdk': 'Codex',
  '@anthropic-ai/claude-agent-sdk': 'Claude',
};

/** 설치 스크립트가 알려 주는 단계. 모르는 단계는 문구 없이 "설치 중"만 보인다. */
const STEP_KEYS: Record<string, string> = {
  install: 'version.agentSdk.steps.install',
  typecheck: 'version.agentSdk.steps.check',
  test: 'version.agentSdk.steps.check',
  smoke: 'version.agentSdk.steps.smoke',
  restore: 'version.agentSdk.steps.restore',
};

type UpdateGroup = { label: string; version: string; names: string[]; update: AgentSdkUpdate };

/** 함께 오르는 패키지를 한 상자로 묶는다. 상태도 함께 움직이므로 첫 것을 대표로 쓴다. */
function groupUpdates(updates: AgentSdkUpdate[]): UpdateGroup[] {
  const groups = new Map<string, UpdateGroup>();
  for (const update of updates) {
    const label = AGENT_SDK_LABELS[update.name] ?? update.name;
    const group = groups.get(label);
    if (group) group.names.push(update.name);
    else groups.set(label, { label, version: update.latest, names: [update.name], update });
  }
  return [...groups.values()];
}

type AgentSdkUpdateBannerProps = {
  updates: AgentSdkUpdate[];
  /** 누른 결과가 바로 보이도록 서버 상태를 다시 읽는다. */
  onChanged: () => Promise<void>;
  /** 설치가 끝난 뒤의 재시작. 화면에서 할 수 없는 서버면 없다. */
  onRestart?: () => void;
  t: TFunction;
};

/** Used by SidebarFooter to install or skip new Codex and Claude SDK versions without a restart. */
export function AgentSdkUpdateBanner({ updates, onChanged, onRestart, t }: AgentSdkUpdateBannerProps) {
  // 요청을 보내고 서버 상태가 바뀌어 돌아오기까지, 같은 단추를 또 누르지 못하게 한다.
  const [isSubmitting, setIsSubmitting] = useState(false);
  // 요청 자체가 거절되면 서버 상태에는 남지 않으므로 여기서 보여준다.
  const [error, setError] = useState<{ label: string; message: string } | null>(null);
  // 설치가 끝난 알림은 건너뛸 버전이 없다. 닫으면 이 탭에서만 감춘다.
  const [closedVersions, setClosedVersions] = useState<string[]>([]);

  const groups = groupUpdates(updates).filter(({ label, version, update }) => (
    update.status !== 'applied' || !closedVersions.includes(`${label} ${version}`)
  ));
  if (groups.length === 0) return null;

  const isInstalling = groups.some(({ update }) => update.status === 'running');

  const submit = async (label: string, request: () => Promise<Response>) => {
    setIsSubmitting(true);
    setError(null);
    try {
      await readApiJson(await request());
      await onChanged();
    } catch (caught) {
      setError({ label, message: caught instanceof Error ? caught.message : String(caught) });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <div className="nav-divider" />
      <div className="space-y-1.5 px-2 py-1.5">
        {groups.map(({ label, version, names, update }) => {
          const { status } = update;
          const title = `${label} ${version}`;
          const stepKey = STEP_KEYS[update.step ?? ''];
          const canInstall = status === 'available' || status === 'failed';
          return (
            <UpdateNotice
              key={label}
              status={status}
              title={t(`version.agentSdk.${status}`, { name: title })}
              details={[
                status === 'running' && stepKey ? t(stepKey) : null,
                error?.label === label ? error.message : status === 'failed' ? update.reason : null,
              ]}
              actions={canInstall ? [
                {
                  label: t(status === 'failed' ? 'version.agentSdk.retry' : 'version.agentSdk.install'),
                  primary: true,
                  disabled: isSubmitting || isInstalling,
                  onClick: () => void submit(label, () => api.system.updateAgentSdk(names)),
                },
                {
                  label: t('version.agentSdk.skip'),
                  disabled: isSubmitting,
                  onClick: () => void submit(label, () => api.system.skipAgentSdk(names)),
                },
              ] : status === 'applied' && onRestart && !isInstalling ? [
                { label: t('version.restart.action'), primary: true, onClick: onRestart },
              ] : []}
              close={status === 'applied' ? {
                label: t('version.agentSdk.close'),
                onClick: () => setClosedVersions((previous) => [...previous, title]),
              } : undefined}
            />
          );
        })}
      </div>
    </>
  );
}
