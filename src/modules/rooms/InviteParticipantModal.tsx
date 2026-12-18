import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { BookmarkPlus, ChevronDown, ChevronRight, ListPlus, Plus, Settings2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useRoomRolePresets } from '@/modules/rooms/hooks/useRoomRolePresets';
import RoomPresetManager from '@/modules/rooms/RoomPresetManager';
import {
  addRoomRolePreset,
  isValidRoomDisplayName,
  pickAvailableDisplayName,
} from '@/modules/rooms/utils/roomRolePresets';
import type { RoomRolePreset } from '@/modules/rooms/utils/roomRolePresets';
import { api, readApiJson } from '@/shared/api';
import { ROOM_INVITABLE_PROVIDERS } from '@/shared/constants';
import { useEnabledProviders } from '@/shared/hooks/useEnabledProviders';
import type { ClaudeAccount, ProviderModelsDefinition, RoomDetail } from '@/shared/types';
import { Button, Dialog, DialogContent, DialogTitle, LLMProviderLogo } from '@/shared/ui';
import { cn } from '@/shared/utils';

/**
 * Where the invitee goes: a plain session becoming a room, or an existing room.
 *
 * `create` 는 호스트 세션 id 를 보낼 때 받아 온다. 아직 한 마디도 하지 않은 새
 * 대화에는 세션이 없어서, 초대를 누르는 순간에 만들어야 하기 때문이다.
 */
type InviteTarget =
  /**
   * `fresh` 는 아직 한 마디도 하지 않은 새 대화다. 남길 대화가 없으니 따로 "내
   * 세션" 을 두지 않고, 방장으로 고른 사람이 곧 이 세션이 된다 — 그 사람의
   * 프로바이더로 세션을 열도록 `resolveHostSessionId` 에 넘긴다.
   */
  | { kind: 'create'; fresh?: boolean; resolveHostSessionId: (provider?: string) => Promise<string> }
  | { kind: 'add'; roomId: string };

type InviteParticipantModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: InviteTarget;
  /** Display names already used in the room, rejected before the request goes out. */
  takenNames: string[];
  onInvited: (detail: RoomDetail) => void;
};

/** 한 명분 초대 내용. 서버에 그대로 보낸다. */
type InviteeInput = {
  provider: string;
  model: string | null;
  /** 등록된 Claude 계정 id. Claude 가 아니면 비워 둔다. */
  claudeAccountId?: string | null;
  displayName: string;
  roleName: string;
  rolePrompt?: string;
  persona?: string;
  status: 'active' | 'standby';
};

/** 목록에 담아 둔 한 명. `uid` 는 이름을 고쳐도 줄이 다시 그려지지 않게 붙인 화면용 번호다. */
type QueuedInvitee = InviteeInput & { uid: number };

/** 사람마다 고르는 엔진. 로컬은 로컬 모델을 연결한 Claude 계정으로 Claude 를 돌린다. */
type InviteeEngine = Pick<InviteeInput, 'provider' | 'model' | 'claudeAccountId'>;
type EngineKind = 'claude' | 'codex' | 'local';

const FIELD_CLASS = 'w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none';
const QUEUE_FIELD_CLASS = 'rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground focus:border-primary focus:outline-none';

let nextQueueUid = 1;

type EngineRowProps = {
  value: InviteeEngine;
  onChange: (next: InviteeEngine) => void;
  /** 쓸 수 있는(켜 둔) 프로바이더. */
  providers: readonly string[];
  modelCatalogs: Record<string, ProviderModelsDefinition>;
  /** 로그인한 Claude 계정. 로컬 모델 계정은 뺐다. */
  claudeAccounts: ClaudeAccount[];
  /** 로컬 모델을 연결한 계정. 없으면 로컬 단추를 숨긴다. */
  localAccounts: ClaudeAccount[];
  labels: { group: string; model: string; account: string };
};

/**
 * 프로바이더(Claude·Codex·로컬)와 모델, Claude 계정을 한 줄에 고른다. 폼과 목록의 줄이 함께 쓴다.
 * 계정은 Claude 일 때만 필요하므로 그때만 좁게 보인다. 로컬은 모델 칸에서 연결한 로컬 모델을 고른다.
 */
function EngineRow({ value, onChange, providers, modelCatalogs, claudeAccounts, localAccounts, labels }: EngineRowProps) {
  const { t } = useTranslation('chat');
  const localIds = new Set(localAccounts.map((account) => account.id));
  const kind: EngineKind = value.provider === 'claude' && value.claudeAccountId && localIds.has(value.claudeAccountId)
    ? 'local'
    : value.provider === 'codex' ? 'codex' : 'claude';
  const kinds: EngineKind[] = [...ROOM_INVITABLE_PROVIDERS, ...(localAccounts.length > 0 ? ['local' as const] : [])];

  const pick = (next: EngineKind) => {
    if (next === kind) return;
    if (next === 'local') {
      onChange({ provider: 'claude', model: null, claudeAccountId: localAccounts[0]?.id ?? null });
      return;
    }
    onChange({ provider: next, model: null, claudeAccountId: null });
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label={labels.group}>
        {kinds.map((option) => (
          <button
            key={option}
            type="button"
            disabled={option !== 'local' && !providers.includes(option)}
            aria-pressed={kind === option}
            onClick={() => pick(option)}
            className={cn(
              'flex items-center gap-1 px-2 py-1 text-xs transition-colors disabled:opacity-40',
              kind === option ? 'bg-primary/15 font-medium' : 'text-muted-foreground hover:bg-accent',
            )}
          >
            <LLMProviderLogo provider={option} className="h-3.5 w-3.5" />
            {option === 'codex' ? 'Codex' : option === 'local' ? t('rooms.engineLocal') : 'Claude'}
          </button>
        ))}
      </div>
      {kind === 'local' && localAccounts.length === 1 ? (
        // 고를 것이 하나뿐이면 목록 대신 이름만 보인다. macOS 는 항목이 하나인 목록을 칸 위에
        // 반투명하게 겹쳐 띄워, 글자가 두 번 찍힌 것처럼 보인다.
        <span aria-label={labels.model} className={cn(QUEUE_FIELD_CLASS, 'min-w-0 flex-1 truncate')}>
          {localAccounts[0].local?.name ?? localAccounts[0].label}
        </span>
      ) : kind === 'local' ? (
        <select
          value={value.claudeAccountId ?? ''}
          onChange={(event) => onChange({ provider: 'claude', model: null, claudeAccountId: event.target.value || null })}
          aria-label={labels.model}
          className={cn(QUEUE_FIELD_CLASS, 'min-w-0 flex-1')}
        >
          {localAccounts.map((account) => (
            <option key={account.id} value={account.id}>{account.local?.name ?? account.label}</option>
          ))}
        </select>
      ) : (
        <select
          value={value.model ?? ''}
          onChange={(event) => onChange({ ...value, model: event.target.value || null })}
          aria-label={labels.model}
          className={cn(QUEUE_FIELD_CLASS, 'min-w-0 flex-1')}
        >
          <option value="">{t('rooms.modelDefault')}</option>
          {(modelCatalogs[value.provider]?.OPTIONS ?? []).map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      )}
      {kind === 'claude' && claudeAccounts.length > 0 && (
        <select
          value={value.claudeAccountId ?? ''}
          onChange={(event) => onChange({ ...value, claudeAccountId: event.target.value || null })}
          aria-label={labels.account}
          className={cn(QUEUE_FIELD_CLASS, 'w-36 flex-none')}
        >
          <option value="">{t('rooms.claudeAccountDefault')}</option>
          {claudeAccounts.map((account) => (
            <option key={account.id} value={account.id}>{account.label}</option>
          ))}
        </select>
      )}
    </div>
  );
}

/**
 * Invite form shared by InviteParticipantButton (first invite, which creates
 * the room) and RoomInterface (adding a member to an existing room).
 */
export default function InviteParticipantModal({
  open,
  onOpenChange,
  target,
  takenNames,
  onInvited,
}: InviteParticipantModalProps) {
  const { t } = useTranslation('chat');
  const enabledProviders = useEnabledProviders();
  const providers = useMemo(
    () => ROOM_INVITABLE_PROVIDERS.filter((provider) => enabledProviders.includes(provider)),
    [enabledProviders],
  );

  // 폼으로 적는 사람의 프로바이더·모델·계정. 화면에 따로 고르는 칸은 없고, 목록에
  // 담긴 뒤 줄마다 고른다. 담긴 사람을 폼으로 꺼내 고칠 때 고른 값을 잃지 않게 둔다.
  const defaultProvider = providers[0] ?? 'claude';
  const [provider, setProvider] = useState<string>(defaultProvider);
  const [model, setModel] = useState('');
  const [claudeAccountId, setClaudeAccountId] = useState('');
  const [claudeAccounts, setClaudeAccounts] = useState<ClaudeAccount[]>([]);
  const [displayName, setDisplayName] = useState('');
  const [roleName, setRoleName] = useState('');
  const [rolePrompt, setRolePrompt] = useState('');
  const [persona, setPersona] = useState('');
  // 명단에 담을지(불러야 옴) 바로 들일지(매 차례 함께 돎).
  const [joinNow, setJoinNow] = useState(false);
  // Optional host identity, only sent with the first invite.
  const [hostDisplayName, setHostDisplayName] = useState('');
  const [hostRoleName, setHostRoleName] = useState('');
  const [hostRolePrompt, setHostRolePrompt] = useState('');
  const [hostPersona, setHostPersona] = useState('');
  // 새로 적는 폼을 펼쳤는지. 프리셋으로 담는 일이 대부분이라 접어 두고, 프리셋이 없으면 펼친다.
  const [formOpen, setFormOpen] = useState(false);
  // 목록에서 이름·역할·지시·성향을 펼쳐 고치는 중인 줄.
  const [editingUid, setEditingUid] = useState<number | null>(null);
  // 초대 폼과 프리셋 관리 화면 중 무엇을 보여줄지.
  const [view, setView] = useState<'invite' | 'presets'>('invite');
  // 폼에 채운 프리셋. 저장 직후 그 칩을 알아보는 데만 쓴다.
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [hostPresetId, setHostPresetId] = useState<string>('');
  // "프리셋으로 저장"을 누른 직후 잠깐 보여주는 확인 표시.
  const [presetSaved, setPresetSaved] = useState(false);
  const presets = useRoomRolePresets();
  // Model lists fetched so far, by provider; the select reads the chosen one.
  const [modelCatalogs, setModelCatalogs] = useState<Record<string, ProviderModelsDefinition>>({});
  // "목록에 담기" 로 쌓아 둔 사람. 초대를 누르면 폼에 남은 사람과 함께 차례로 들어온다.
  const [queue, setQueue] = useState<QueuedInvitee[]>([]);
  // 방장으로 세울 초대 대상의 이름. 비어 있으면 처음 만들 때는 내 세션, 더할 때는 지금 방장 그대로다.
  const [leaderName, setLeaderName] = useState('');
  // 여럿을 초대하다 룸을 만든 뒤 실패했으면, 다시 누를 때는 그 룸에 더한다.
  const [createdRoomId, setCreatedRoomId] = useState<string | null>(null);
  // In-flight flag so a double click cannot invite twice.
  const [submitting, setSubmitting] = useState(false);
  // Server (or validation) message shown above the buttons.
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 목록의 줄마다 프로바이더를 따로 고르므로, 쓸 수 있는 프로바이더의 모델 목록을 모두 받아 둔다.
  const missingCatalogs = providers.filter((option) => !modelCatalogs[option]).join(',');
  useEffect(() => {
    if (!open || !missingCatalogs) return undefined;
    let cancelled = false;
    for (const option of missingCatalogs.split(',')) {
      void (async () => {
        try {
          const response = await api.providers.models(option);
          const body = await readApiJson<{ data?: { models?: ProviderModelsDefinition } }>(response);
          const models = body.data?.models;
          if (!cancelled && models) {
            setModelCatalogs((previous) => ({ ...previous, [option]: models }));
          }
        } catch {
          // The default model still works without the list.
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [open, missingCatalogs]);

  // Claude 계정 목록. 다른 프로바이더를 고를 땐 쓰지 않아 열릴 때 한 번만 가져온다.
  useEffect(() => {
    if (!open || claudeAccounts.length > 0) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const response = await api.providers.claudeAccounts();
        const body = await readApiJson<{ data?: ClaudeAccount[] }>(response);
        if (!cancelled && Array.isArray(body.data)) {
          setClaudeAccounts(body.data);
        }
      } catch {
        // 계정 선택 없이도 초대는 되니 조용히 넘어간다.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 로컬 모델 계정은 계정 칸이 아니라 "로컬" 로 고른다.
  const localAccounts = useMemo(() => claudeAccounts.filter((account) => account.local), [claudeAccounts]);
  const signedInAccounts = useMemo(() => claudeAccounts.filter((account) => !account.local), [claudeAccounts]);
  const engineLabels = (name?: string) => (name
    ? { group: t('rooms.queueProvider', { name }), model: t('rooms.queueModel', { name }), account: t('rooms.queueClaudeAccount', { name }) }
    : { group: t('rooms.provider'), model: t('rooms.model'), account: t('rooms.claudeAccount') });

  const applyHostPreset = (presetId: string) => {
    setHostPresetId(presetId);
    const preset = presets.find((candidate) => candidate.id === presetId);
    setHostDisplayName(preset?.displayName ?? '');
    setHostRoleName(preset?.roleName ?? '');
    setHostRolePrompt(preset?.rolePrompt ?? '');
    setHostPersona(preset?.persona ?? '');
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setErrorMessage(null);
      setQueue([]);
      setLeaderName('');
      setCreatedRoomId(null);
      setView('invite');
      setSelectedPresetId(null);
      setFormOpen(false);
      setEditingUid(null);
    }
    onOpenChange(next);
  };

  /** 목록의 한 사람만 고친다. 방장으로 고른 사람의 이름을 바꾸면 방장 선택도 따라간다. */
  const updateQueued = (uid: number, patch: Partial<InviteeInput>) => {
    const before = queue.find((invitee) => invitee.uid === uid);
    if (before && patch.displayName !== undefined && leaderName === before.displayName) {
      setLeaderName(patch.displayName.trim());
    }
    setQueue((previous) => previous.map((invitee) => (invitee.uid === uid ? { ...invitee, ...patch } : invitee)));
  };

  // 처음 만들 때는 아직 룸이 없으니, 호스트가 쓸 이름도 겹치면 안 되는 이름이다.
  // 목록에 담아 둔 이름도 곧 룸에 들어올 이름이다.
  const baseTakenNames = target.kind === 'create' && !createdRoomId && !target.fresh
    ? [...takenNames, hostDisplayName.trim() || 'Claude']
    : takenNames;
  const allTakenNames = [...baseTakenNames, ...queue.map((invitee) => invitee.displayName.trim())];

  /**
   * 프리셋 칩은 누를 때마다 한 명씩 목록에 담는다. 같은 프리셋을 또 누르면 이름 뒤에 숫자를
   * 붙여 한 명 더 담는다(테스티 → 테스티2). 빼는 것은 목록의 X 로 한다. 프로바이더는 프리셋이
   * 추천하는 것을 쓸 수 있으면 따르고, 모델·계정은 목록에서 사람마다 고른다.
   */
  const addPreset = (preset: RoomRolePreset) => {
    setQueue((previous) => [...previous, {
      uid: nextQueueUid++,
      provider: preset.provider && providers.includes(preset.provider) ? preset.provider : defaultProvider,
      model: null,
      claudeAccountId: null,
      displayName: pickAvailableDisplayName(preset.displayName, allTakenNames),
      roleName: preset.roleName,
      rolePrompt: preset.rolePrompt || undefined,
      persona: preset.persona || undefined,
      status: joinNow ? 'active' : 'standby',
    }]);
  };

  const saveCurrentAsPreset = () => {
    const saved = addRoomRolePreset({
      displayName: displayName.trim(),
      roleName: roleName.trim(),
      rolePrompt: rolePrompt.trim(),
      persona: persona.trim(),
      provider: provider === 'claude' || provider === 'codex' ? provider : null,
    });
    if (saved) {
      setSelectedPresetId(saved.id);
      setPresetSaved(true);
      window.setTimeout(() => setPresetSaved(false), 1500);
    }
  };

  const trimmedName = displayName.trim();
  const nameInvalid = trimmedName.length > 0 && !isValidRoomDisplayName(trimmedName);
  const nameTaken = allTakenNames.some((name) => name.toLowerCase() === trimmedName.toLowerCase());
  // 목록에서 고친 이름도 올바르고 서로 겹치지 않아야 보낼 수 있다.
  const queueNameProblem = (invitee: QueuedInvitee): 'invalid' | 'taken' | 'role' | null => {
    const name = invitee.displayName.trim();
    if (!isValidRoomDisplayName(name)) return 'invalid';
    const others = [
      ...baseTakenNames,
      ...queue.filter((other) => other.uid !== invitee.uid).map((other) => other.displayName.trim()),
    ];
    if (others.some((other) => other.toLowerCase() === name.toLowerCase())) return 'taken';
    if (!invitee.roleName.trim()) return 'role';
    return null;
  };
  const queueValid = queue.every((invitee) => queueNameProblem(invitee) === null);
  const formValid = isValidRoomDisplayName(trimmedName) && !nameTaken && roleName.trim().length > 0;
  // 폼이 비었으면 담아 둔 사람만 초대한다. 뭔가 적혀 있으면 그것도 올바라야 한다.
  const formEmpty = !trimmedName && !roleName.trim();
  const inviteCount = queue.length + (formValid ? 1 : 0);
  const canSubmit = !submitting && queueValid && (formValid || (formEmpty && queue.length > 0));
  // 룸을 처음 만들 때의 첫 참가자는 늘 상주다. 부를 호스트가 아직 말하기 전이다.
  const firstCreatesRoom = target.kind === 'create' && !createdRoomId;
  // 새 대화로 처음 만드는 중이면 방장이 원래 세션이 된다. 따로 "내 세션" 은 없다.
  const leaderIsHostSession = firstCreatesRoom && target.kind === 'create' && Boolean(target.fresh);
  const showJoinMode = target.kind === 'add' || createdRoomId !== null || queue.length > 0;
  // 방장으로 고를 수 있는 초대 대상. 고른 사람이 목록에서 빠졌으면 고르지 않은 것으로 본다.
  const leaderCandidates = [...queue.map((invitee) => invitee.displayName.trim()), ...(formValid ? [trimmedName] : [])];
  const effectiveLeaderName = leaderCandidates.includes(leaderName)
    ? leaderName
    : leaderIsHostSession ? (leaderCandidates[0] ?? '') : '';
  const showLeaderPick = firstCreatesRoom || leaderCandidates.length > 0;

  const resetForm = () => {
    setProvider(defaultProvider);
    setModel('');
    setClaudeAccountId('');
    setDisplayName('');
    setRoleName('');
    setRolePrompt('');
    setPersona('');
    setSelectedPresetId(null);
  };

  const buildInvitee = (): InviteeInput => ({
    provider,
    model: model || null,
    claudeAccountId: provider === 'claude' ? (claudeAccountId || null) : null,
    displayName: trimmedName,
    roleName: roleName.trim(),
    rolePrompt: rolePrompt.trim() || undefined,
    persona: persona.trim() || undefined,
    status: joinNow ? 'active' : 'standby',
  });

  const addToQueue = () => {
    if (!formValid) return;
    setQueue((previous) => [...previous, { ...buildInvitee(), uid: nextQueueUid++ }]);
    resetForm();
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setErrorMessage(null);
    // 방장으로 세울 사람은 상주로 들인다 — 방장은 사용자 글을 먼저 받는다.
    const invitees: InviteeInput[] = [...queue, ...(formValid ? [{ ...buildInvitee(), uid: 0 }] : [])]
      .map(({ uid: _uid, ...raw }) => ({ ...raw, displayName: raw.displayName.trim(), roleName: raw.roleName.trim() }))
      .map((invitee, index) => (
        (index === 0 && firstCreatesRoom) || invitee.displayName === effectiveLeaderName
          ? { ...invitee, status: 'active' as const }
          : invitee
      ));
    // 새 대화면 방장이 곧 원래 세션이라 초대 목록에서 빠지고 룸을 만들 때 호스트로 간다.
    const leaderAsHost = leaderIsHostSession
      ? invitees.find((invitee) => invitee.displayName === effectiveLeaderName) ?? null
      : null;
    const pending = invitees.filter((invitee) => invitee !== leaderAsHost);
    // 들어간 사람의 이름. 실패하면 아직 안 들어간 사람만 목록에 남긴다.
    const joined = new Set<string>();
    let roomId = target.kind === 'add' ? target.roomId : createdRoomId;
    let leaderParticipantId: string | null = null;

    const accept = (detail: RoomDetail | undefined, participant: InviteeInput | null) => {
      if (!detail) return;
      if (!roomId) {
        roomId = detail.room.roomId;
        setCreatedRoomId(roomId);
      }
      if (participant && !leaderAsHost && participant.displayName === effectiveLeaderName) {
        leaderParticipantId = detail.participants
          .find((member) => member.displayName === participant.displayName)?.participantId ?? null;
      }
      onInvited(detail);
    };

    try {
      if (!roomId && target.kind === 'create') {
        const participant = pending.shift() ?? null;
        const host = leaderAsHost
          ? {
            displayName: leaderAsHost.displayName,
            roleName: leaderAsHost.roleName,
            rolePrompt: leaderAsHost.rolePrompt,
            persona: leaderAsHost.persona,
            model: leaderAsHost.model,
            claudeAccountId: leaderAsHost.claudeAccountId,
          }
          : hostDisplayName.trim() || hostRoleName.trim() || hostRolePrompt.trim() || hostPersona.trim()
            ? {
              displayName: hostDisplayName.trim() || undefined,
              roleName: hostRoleName.trim() || undefined,
              rolePrompt: hostRolePrompt.trim() || undefined,
              persona: hostPersona.trim() || undefined,
            }
            : undefined;
        const response = await api.rooms.create({
          hostSessionId: await target.resolveHostSessionId(leaderAsHost?.provider),
          host,
          participant: participant ?? undefined,
        });
        const body = await readApiJson<{ data?: RoomDetail }>(response);
        if (leaderAsHost) joined.add(leaderAsHost.displayName);
        if (participant) joined.add(participant.displayName);
        accept(body.data, participant);
      }
      // 한 명씩 차례로 보낸다. 이름 겹침과 인원 상한을 서버가 한 명마다 따진다.
      for (const participant of pending) {
        const response = await api.rooms.addParticipant(roomId!, participant);
        const body = await readApiJson<{ data?: RoomDetail }>(response);
        joined.add(participant.displayName);
        accept(body.data, participant);
      }
      if (roomId && leaderParticipantId) {
        const response = await api.rooms.setLeader(roomId, leaderParticipantId);
        const body = await readApiJson<{ data?: RoomDetail }>(response);
        if (body.data) onInvited(body.data);
      }
      resetForm();
      handleOpenChange(false);
    } catch (error) {
      // 들어간 사람은 목록에서 빼고, 남은 사람으로 다시 누를 수 있게 한다.
      // 폼에 적힌 사람이 아직 안 들어갔으면 폼에 그대로 둔다.
      // 모두 들어갔는데 실패했다면 방장 넘기기다. 룸의 참가자 설정에서 다시 넘길 수 있다.
      const formName = formValid ? trimmedName : null;
      const formJoined = formName !== null && joined.has(formName);
      setQueue(invitees
        .filter((invitee) => !joined.has(invitee.displayName) && invitee.displayName !== formName)
        .map((invitee) => ({ ...invitee, uid: nextQueueUid++ })));
      if (formJoined) resetForm();
      setErrorMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {/* 사람마다 프로바이더·모델·계정을 한 줄에 고르므로 기본 대화창보다 넓게 연다. */}
      <DialogContent className="max-h-[90vh] w-[calc(100vw-2rem)] max-w-4xl overflow-y-auto p-6">
        <DialogTitle>{t('rooms.inviteTitle')}</DialogTitle>
        {view === 'presets' ? (
          <RoomPresetManager onBack={() => setView('invite')} />
        ) : (
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <h2 className="text-base font-semibold">{t('rooms.inviteTitle')}</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {target.kind === 'add'
                ? t('rooms.inviteDescriptionAdd')
                : target.fresh ? t('rooms.inviteDescriptionCreateFresh') : t('rooms.inviteDescriptionCreate')}
            </p>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">{t('rooms.presets')}</span>
              <button
                type="button"
                onClick={() => setView('presets')}
                className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                <Settings2 className="h-3.5 w-3.5" />
                {t('rooms.presetsManage')}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {presets.length === 0 && (
                <span className="text-xs text-muted-foreground">{t('rooms.presetsEmpty')}</span>
              )}
              {presets.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => addPreset(preset)}
                  title={preset.rolePrompt || preset.roleName}
                  className={cn(
                    'flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
                    selectedPresetId === preset.id ? 'border-primary bg-primary/10' : 'border-border hover:bg-accent',
                  )}
                >
                  <Plus className="h-3 w-3 text-muted-foreground" />
                  {preset.provider && <LLMProviderLogo provider={preset.provider} className="h-3 w-3" />}
                  <span className="font-medium">{preset.displayName}</span>
                  <span className="text-muted-foreground">{preset.roleName}</span>
                </button>
              ))}
            </div>
            {presets.length > 0 && (
              <p className="mt-1.5 text-xs text-muted-foreground">{t('rooms.presetsMultiHint')}</p>
            )}
          </div>

          <div className="rounded-md border border-border/60">
            <button
              type="button"
              onClick={() => setFormOpen((value) => !value)}
              aria-expanded={formOpen || presets.length === 0}
              className="flex w-full items-center gap-1 px-3 py-2 text-xs text-muted-foreground hover:text-foreground"
            >
              {formOpen || presets.length === 0 ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              {t('rooms.newEntry')}
            </button>
            {(formOpen || presets.length === 0) && (
              <div className="space-y-3 px-3 pb-3">
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">{t('rooms.displayName')}</span>
                  <input
                    value={displayName}
                    onChange={(event) => setDisplayName(event.target.value)}
                    placeholder={t('rooms.displayNamePlaceholder')}
                    className={FIELD_CLASS}
                    autoComplete="off"
                  />
                </label>
                <label className="block">
                  <span className="mb-1 block text-xs font-medium text-muted-foreground">{t('rooms.roleName')}</span>
                  <input
                    value={roleName}
                    onChange={(event) => setRoleName(event.target.value)}
                    placeholder={t('rooms.roleNamePlaceholder')}
                    className={FIELD_CLASS}
                    autoComplete="off"
                  />
                </label>
              </div>
              {(nameInvalid || nameTaken) && (
                <p className="text-xs text-red-600 dark:text-red-400">
                  {nameInvalid ? t('rooms.displayNameInvalid') : t('rooms.displayNameTaken')}
                </p>
              )}

              <EngineRow
                value={{ provider, model: model || null, claudeAccountId: claudeAccountId || null }}
                onChange={(next) => {
                  setProvider(next.provider);
                  setModel(next.model ?? '');
                  setClaudeAccountId(next.claudeAccountId ?? '');
                }}
                providers={providers}
                modelCatalogs={modelCatalogs}
                claudeAccounts={signedInAccounts}
                localAccounts={localAccounts}
                labels={engineLabels()}
              />

              <div className="grid gap-3 md:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">{t('rooms.rolePrompt')}</span>
                <textarea
                  value={rolePrompt}
                  onChange={(event) => setRolePrompt(event.target.value)}
                  placeholder={t('rooms.rolePromptPlaceholder')}
                  rows={3}
                  className={FIELD_CLASS}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-muted-foreground">{t('rooms.persona')}</span>
                <textarea
                  value={persona}
                  onChange={(event) => setPersona(event.target.value)}
                  placeholder={t('rooms.personaPlaceholder')}
                  rows={3}
                  className={FIELD_CLASS}
                />
              </label>
              </div>
              <div className="-mt-1 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={addToQueue}
                  disabled={!formValid}
                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  <ListPlus className="h-3.5 w-3.5" />
                  {t('rooms.queueAdd')}
                </button>
                <button
                  type="button"
                  onClick={saveCurrentAsPreset}
                  disabled={!isValidRoomDisplayName(trimmedName) || !roleName.trim()}
                  className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />
                  {presetSaved ? t('rooms.presetSaved') : t('rooms.presetSaveCurrent')}
                </button>
              </div>

              </div>
            )}
          </div>

          {showJoinMode && (
            <div className="rounded-md border border-border/60 px-3 py-2">
              <div className="inline-flex overflow-hidden rounded-md border border-border text-xs" role="group" aria-label={t('rooms.joinMode')}>
                {([false, true] as const).map((value) => (
                  <button
                    key={String(value)}
                    type="button"
                    aria-pressed={joinNow === value}
                    onClick={() => setJoinNow(value)}
                    className={cn(
                      'px-2.5 py-1 transition-colors',
                      joinNow === value
                        ? 'bg-primary/15 font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    {value ? t('rooms.joinNow') : t('rooms.joinOnCall')}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">
                {joinNow ? t('rooms.joinNowHint') : t('rooms.joinOnCallHint')}
              </p>
            </div>
          )}

          {queue.length > 0 && (
            <div className="rounded-md border border-border/60 px-3 py-2">
              <ul className="space-y-2">
                {queue.map((invitee, index) => {
                  const name = invitee.displayName.trim();
                  const editing = editingUid === invitee.uid;
                  const problem = queueNameProblem(invitee);
                  return (
                    <li key={invitee.uid} className="space-y-1.5 border-b border-border/40 pb-2 last:border-b-0 last:pb-0">
                      <div className="flex items-center gap-1 text-xs">
                        <button
                          type="button"
                          onClick={() => setEditingUid(editing ? null : invitee.uid)}
                          aria-expanded={editing}
                          title={t('rooms.queueEdit', { name })}
                          className={cn('flex min-w-0 items-center gap-1 hover:text-primary', problem && 'text-red-600 dark:text-red-400')}
                        >
                          {editing ? <ChevronDown className="h-3 w-3 flex-none" /> : <ChevronRight className="h-3 w-3 flex-none" />}
                          <span className="truncate font-medium">{name || '—'}</span>
                          <span className="truncate text-muted-foreground">{invitee.roleName}</span>
                        </button>
                        {name === effectiveLeaderName && <span className="text-primary">· {t('rooms.leader')}</span>}
                        {(invitee.status === 'active' || (index === 0 && firstCreatesRoom) || name === effectiveLeaderName)
                          && <span className="text-muted-foreground">· {t('rooms.joinNow')}</span>}
                        <button
                          type="button"
                          onClick={() => setQueue((previous) => previous.filter((other) => other.uid !== invitee.uid))}
                          aria-label={t('rooms.queueRemove', { name })}
                          className="ml-auto text-muted-foreground hover:text-foreground"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      {editing && (
                        <div className="space-y-1.5">
                          <div className="grid grid-cols-2 gap-1.5">
                            <input
                              value={invitee.displayName}
                              onChange={(event) => updateQueued(invitee.uid, { displayName: event.target.value })}
                              aria-label={t('rooms.queueDisplayName', { name })}
                              placeholder={t('rooms.displayName')}
                              className={QUEUE_FIELD_CLASS}
                              autoComplete="off"
                            />
                            <input
                              value={invitee.roleName}
                              onChange={(event) => updateQueued(invitee.uid, { roleName: event.target.value })}
                              aria-label={t('rooms.queueRoleName', { name })}
                              placeholder={t('rooms.roleName')}
                              className={QUEUE_FIELD_CLASS}
                              autoComplete="off"
                            />
                          </div>
                          <textarea
                            value={invitee.rolePrompt ?? ''}
                            onChange={(event) => updateQueued(invitee.uid, { rolePrompt: event.target.value || undefined })}
                            aria-label={t('rooms.queueRolePrompt', { name })}
                            placeholder={t('rooms.rolePromptPlaceholder')}
                            rows={2}
                            className={cn(QUEUE_FIELD_CLASS, 'w-full')}
                          />
                          <textarea
                            value={invitee.persona ?? ''}
                            onChange={(event) => updateQueued(invitee.uid, { persona: event.target.value || undefined })}
                            aria-label={t('rooms.queuePersona', { name })}
                            placeholder={t('rooms.personaPlaceholder')}
                            rows={2}
                            className={cn(QUEUE_FIELD_CLASS, 'w-full')}
                          />
                        </div>
                      )}
                      {problem && problem !== 'role' && (
                        <p className="text-xs text-red-600 dark:text-red-400">
                          {problem === 'invalid' ? t('rooms.displayNameInvalid') : t('rooms.displayNameTaken')}
                        </p>
                      )}
                      <EngineRow
                        value={invitee}
                        onChange={(next) => updateQueued(invitee.uid, next)}
                        providers={providers}
                        modelCatalogs={modelCatalogs}
                        claudeAccounts={signedInAccounts}
                        localAccounts={localAccounts}
                        labels={engineLabels(name)}
                      />
                    </li>
                  );
                })}
              </ul>
              <p className="mt-1.5 text-xs text-muted-foreground">{t('rooms.queueHint')}</p>
            </div>
          )}

          {target.kind === 'create' && !createdRoomId && !leaderIsHostSession && (
            <details open className="rounded-md border border-border/60 px-3 py-2">
              <summary className="cursor-pointer text-xs text-muted-foreground">{t('rooms.hostSection')}</summary>
              <select
                value={hostPresetId}
                onChange={(event) => applyHostPreset(event.target.value)}
                aria-label={t('rooms.hostPreset')}
                className={cn(FIELD_CLASS, 'mt-2')}
              >
                <option value="">{t('rooms.hostPresetNone')}</option>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>{preset.displayName} · {preset.roleName}</option>
                ))}
              </select>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <input
                  value={hostDisplayName}
                  onChange={(event) => setHostDisplayName(event.target.value)}
                  placeholder={t('rooms.hostDisplayName')}
                  aria-label={t('rooms.hostDisplayName')}
                  className={FIELD_CLASS}
                  autoComplete="off"
                />
                <input
                  value={hostRoleName}
                  onChange={(event) => setHostRoleName(event.target.value)}
                  placeholder={t('rooms.hostRoleName')}
                  aria-label={t('rooms.hostRoleName')}
                  className={FIELD_CLASS}
                  autoComplete="off"
                />
              </div>
            </details>
          )}

          {showLeaderPick && (
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">{t('rooms.leaderPick')}</span>
              <select
                value={effectiveLeaderName}
                onChange={(event) => setLeaderName(event.target.value)}
                aria-label={t('rooms.leaderPick')}
                className={FIELD_CLASS}
              >
                {/* 새 대화에는 남길 "내 세션" 이 없다. 고른 방장이 곧 이 세션이다. */}
                {!leaderIsHostSession && (
                  <option value="">
                    {firstCreatesRoom
                      ? t('rooms.leaderMySession', { name: hostDisplayName.trim() || 'Claude' })
                      : t('rooms.leaderKeep')}
                  </option>
                )}
                {leaderIsHostSession && leaderCandidates.length === 0 && (
                  <option value="">{t('rooms.leaderPickEmpty')}</option>
                )}
                {leaderCandidates.map((name) => (
                  <option key={name} value={name}>{name}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-muted-foreground">
                {leaderIsHostSession ? t('rooms.leaderPickHintFresh') : t('rooms.leaderPickHint')}
              </p>
            </label>
          )}

          {errorMessage && (
            <p role="alert" className="rounded-md bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {errorMessage}
            </p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="outline" size="sm" onClick={() => handleOpenChange(false)}>
              {t('rooms.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!canSubmit}>
              {submitting ? t('rooms.inviting') : inviteCount > 1 ? t('rooms.inviteMany', { count: inviteCount }) : t('rooms.invite')}
            </Button>
          </div>
        </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
