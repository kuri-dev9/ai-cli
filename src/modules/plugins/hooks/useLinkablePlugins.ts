import { useEffect, useState } from 'react';

import { api } from '@/shared/api';
import type { LinkablePlugin, Plugin } from '@/shared/types';

/** 등록된 프로젝트 폴더에서 찾은, 아직 연결하지 않은 플러그인. 설치 목록이 바뀌면 다시 찾는다. */
export function useLinkablePlugins(plugins: Plugin[]): LinkablePlugin[] {
  // 서버가 찾아 준 목록. 찾지 못해도 주소나 폴더로 설치할 수 있으므로 오류는 알리지 않는다.
  const [linkable, setLinkable] = useState<LinkablePlugin[]>([]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await api.plugins.linkable();
        const data = response.ok ? await response.json() : null;
        if (active) setLinkable(data?.plugins ?? []);
      } catch {
        if (active) setLinkable([]);
      }
    })();
    return () => { active = false; };
  }, [plugins]);

  return linkable;
}
