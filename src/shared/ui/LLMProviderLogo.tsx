import { Cpu } from 'lucide-react';

import type { LLMProvider } from '@/shared/types';
import ClaudeLogo from '@/shared/ui/ClaudeLogo';
import CodexLogo from '@/shared/ui/CodexLogo';
import CursorLogo from '@/shared/ui/CursorLogo';
import LocalModelLogo from '@/shared/ui/LocalModelLogo';
import OpenCodeLogo from '@/shared/ui/OpenCodeLogo';

type LLMProviderLogoProps = {
  /** 제공자, 또는 `getAgentMark` 가 준 `local:<모델 이름>`. `local` 은 로컬 모델 전체를 가리킨다. */
  provider?: LLMProvider | string | null;
  className?: string;
};

/** Used by the chat, onboarding, project-workspace, settings and sidebar modules to show which coding agent a session or project belongs to. */
export function LLMProviderLogo({
  provider = 'claude',
  className = 'w-5 h-5',
}: LLMProviderLogoProps) {
  if (provider === 'cursor') {
    return <CursorLogo className={className} />;
  }

  if (provider === 'codex') {
    return <CodexLogo className={className} />;
  }

  if (provider === 'opencode') {
    return <OpenCodeLogo className={className} />;
  }

  if (provider?.startsWith('local:')) {
    return <LocalModelLogo model={provider.slice('local:'.length)} className={className} />;
  }

  // 이 컴퓨터에서 도는 모델.
  if (provider === 'local') {
    return <Cpu className={className} />;
  }

  return <ClaudeLogo className={className} />;
}
