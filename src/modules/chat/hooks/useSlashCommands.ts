import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, KeyboardEvent, RefObject, SetStateAction } from 'react';

import { api } from '@/shared/api';
import { safeLocalStorage } from '@/modules/chat/utils/chatStorage';
import { SKILLS_CHANGED_EVENT } from '@/shared/constants';
import { useDisabledSkills } from '@/shared/hooks/useDisabledSkills';
import type { CommandMenuKind, LLMProvider, Project, SlashCommand } from '@/shared/types';

const COMMAND_QUERY_DEBOUNCE_MS = 150;


type UseSlashCommandsOptions = {
  selectedProject: Project | null;
  provider: LLMProvider;
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  textareaRef: RefObject<HTMLTextAreaElement>;
  onExecuteCommand: (command: SlashCommand, rawInput?: string) => void | Promise<void>;
};

type ProviderSkill = {
  name: string;
  description?: string;
  command: string;
  scope: string;
  sourcePath?: string;
  pluginName?: string;
  pluginId?: string;
};

type ProviderSkillsResponse = {
  success?: boolean;
  data?: {
    skills?: ProviderSkill[];
  };
};

const getCommandHistoryKey = (projectName: string) => `command_history_${projectName}`;

const readCommandHistory = (projectName: string): Record<string, number> => {
  const history = safeLocalStorage.getItem(getCommandHistoryKey(projectName));
  if (!history) {
    return {};
  }

  try {
    return JSON.parse(history);
  } catch (error) {
    console.error('Error parsing command history:', error);
    return {};
  }
};

const saveCommandHistory = (projectName: string, history: Record<string, number>) => {
  safeLocalStorage.setItem(getCommandHistoryKey(projectName), JSON.stringify(history));
};

const isPromiseLike = (value: unknown): value is Promise<unknown> =>
  Boolean(value) && typeof (value as Promise<unknown>).then === 'function';

const isSkillCommand = (command: SlashCommand) =>
  command.type === 'skill' || command.metadata?.type === 'skill';


/**
 * 이 명령이 "실행"되는 것인지, 입력창에 남아 프롬프트의 일부가 되는 것인지.
 *
 * 스킬이 후자다. 고르면 입력창에 꽂히고, 뒤에 할 말을 이어 쓴 다음 보통
 * 메시지처럼 전송된다.
 *
 * 메뉴에서 고르는 경로와 전송하는 경로가 이 판정을 **같이** 써야 한다. 한쪽만
 * 좁게 보면 접두어를 보낼 때마다 커스텀 명령 실행 API 로 넘어가 "Command path
 * is required" 로 끝난다 — 실행할 파일이 없는 명령이니 당연한 결과다.
 */
export const isPromptPrefixCommand = (command: SlashCommand) =>
  isSkillCommand(command) || command.type === 'prefix';

const insertsIntoInput = isPromptPrefixCommand;

const dedupeProviderSkills = (skills: ProviderSkill[]): ProviderSkill[] => {
  const seenCommands = new Set<string>();

  return skills.filter((skill) => {
    // Multiple physical Claude plugin folders can expose the same invocation.
    // The slash menu should show each executable command only once.
    const key = skill.command;
    if (seenCommands.has(key)) {
      return false;
    }

    seenCommands.add(key);
    return true;
  });
};

const mapSkillToSlashCommand = (skill: ProviderSkill): SlashCommand => ({
  name: skill.command,
  description: skill.description,
  namespace: 'skill',
  path: skill.sourcePath,
  type: 'skill',
  metadata: {
    scope: skill.scope,
    sourcePath: skill.sourcePath,
    pluginName: skill.pluginName,
    pluginId: skill.pluginId,
    skillName: skill.name,
  },
});

const filterSlashCommands = (
  commands: SlashCommand[],
  query: string,
): SlashCommand[] => {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return commands;
  }

  const commandPrefix = normalizedQuery.startsWith('/')
    ? normalizedQuery
    : `/${normalizedQuery}`;
  const namePrefixMatches = commands.filter((command) =>
    command.name.toLowerCase().startsWith(commandPrefix),
  );

  // Namespaced commands should behave like path completion. Once a provider
  // namespace is typed, only exact command-prefix matches should stay visible.
  if (normalizedQuery.includes(':') || namePrefixMatches.length > 0) {
    return namePrefixMatches;
  }

  const nameSubstringMatches = commands.filter((command) =>
    command.name.toLowerCase().includes(normalizedQuery),
  );
  if (nameSubstringMatches.length > 0) {
    return nameSubstringMatches;
  }

  return commands.filter((command) =>
    command.description?.toLowerCase().includes(normalizedQuery),
  );
};

export function useSlashCommands({
  selectedProject,
  provider,
  input,
  setInput,
  textareaRef,
  onExecuteCommand,
}: UseSlashCommandsOptions) {
  // 앱이 가진 명령과 사용자가 만든 명령. 바로 오므로 스킬을 기다리지 않고 먼저 보인다.
  const [appCommands, setAppCommands] = useState<SlashCommand[]>([]);
  // CLI 가 이 폴더에서 쓸 수 있다고 답한 스킬. 답하기 전에는 null.
  const [skillCommands, setSkillCommands] = useState<SlashCommand[] | null>(null);
  // 메뉴에 무엇을 보일지. 단추로 열면 한 종류만, `/` 를 쳐서 열면 모두 보인다.
  const [commandMenuKind, setCommandMenuKind] = useState<CommandMenuKind>('all');
  const [showCommandMenu, setShowCommandMenu] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [selectedCommandIndex, setSelectedCommandIndex] = useState(-1);
  const [slashPosition, setSlashPosition] = useState(-1);

  const disabledSkills = useDisabledSkills();
  const projectId = selectedProject?.projectId;
  const workspacePath = selectedProject?.fullPath || selectedProject?.path || '';

  const commandQueryTimerRef = useRef<number | null>(null);

  const clearCommandQueryTimer = useCallback(() => {
    if (commandQueryTimerRef.current !== null) {
      window.clearTimeout(commandQueryTimerRef.current);
      commandQueryTimerRef.current = null;
    }
  }, []);

  const resetCommandMenuState = useCallback(() => {
    setShowCommandMenu(false);
    setSlashPosition(-1);
    setCommandQuery('');
    setSelectedCommandIndex(-1);
    clearCommandQueryTimer();
  }, [clearCommandQueryTimer]);

  useEffect(() => {
    let cancelled = false;
    setAppCommands([]);
    if (!projectId) return undefined;

    const fetchCommands = async () => {
      try {
        const response = await api.commands.list(workspacePath);
        if (!response.ok) {
          throw new Error('Failed to fetch commands');
        }
        const data = await response.json();
        if (cancelled) return;
        setAppCommands([
          ...((data.builtIn || []) as SlashCommand[]).map((command) => ({ ...command, type: 'built-in' })),
          ...((data.custom || []) as SlashCommand[]).map((command) => ({ ...command, type: 'custom' })),
        ]);
      } catch (error) {
        console.error('Error fetching slash commands:', error);
      }
    };

    void fetchCommands();
    return () => {
      cancelled = true;
    };
  }, [projectId, workspacePath]);

  useEffect(() => {
    // 겹쳐 부른 요청 중 마지막 것만 반영한다.
    let latestRequest = 0;
    setSkillCommands(null);
    if (!projectId) return undefined;

    const fetchSkills = async () => {
      latestRequest += 1;
      const request = latestRequest;
      let skills: SlashCommand[] = [];
      try {
        const response = await api.skillLibrary.usable(provider, workspacePath);
        if (!response.ok) {
          throw new Error('Failed to fetch skills');
        }
        const data = (await response.json()) as ProviderSkillsResponse;
        skills = dedupeProviderSkills(data.data?.skills || []).map(mapSkillToSlashCommand);
      } catch (error) {
        console.error('Error fetching skills:', error);
      }
      if (request === latestRequest) setSkillCommands(skills);
    };

    void fetchSkills();
    window.addEventListener(SKILLS_CHANGED_EVENT, fetchSkills);
    return () => {
      latestRequest = -1;
      window.removeEventListener(SKILLS_CHANGED_EVENT, fetchSkills);
    };
  }, [projectId, provider, workspacePath]);

  const slashCommands = useMemo(() => {
    if (!projectId) return [];
    const disabledNames = provider === 'claude' || provider === 'codex' ? disabledSkills[provider] ?? [] : [];
    const appNames = new Set(appCommands.map((command) => command.name));
    const usableSkills = (skillCommands ?? []).filter((command) => (
      // CLI 는 사용자 명령도 스킬로 알려 준다. 같은 이름은 명령 쪽에만 남긴다.
      !appNames.has(command.name) && !disabledNames.includes(String(command.metadata?.skillName))
    ));
    const history = readCommandHistory(projectId);
    return [...appCommands, ...usableSkills].sort((commandA, commandB) => (
      (history[commandB.name] || 0) - (history[commandA.name] || 0)
    ));
  }, [appCommands, disabledSkills, projectId, provider, skillCommands]);

  const menuCommands = useMemo(() => (
    commandMenuKind === 'all'
      ? slashCommands
      : slashCommands.filter((command) => isSkillCommand(command) === (commandMenuKind === 'skills'))
  ), [commandMenuKind, slashCommands]);

  const filteredCommands = useMemo(
    () => filterSlashCommands(menuCommands, commandQuery),
    [commandQuery, menuCommands],
  );

  useEffect(() => {
    if (!showCommandMenu) {
      setSelectedCommandIndex(-1);
    }
  }, [showCommandMenu]);

  const frequentCommands = useMemo(() => {
    if (!selectedProject || menuCommands.length === 0) {
      return [];
    }

    const parsedHistory = readCommandHistory(selectedProject.projectId);

    return menuCommands
      .map((command) => ({
        ...command,
        usageCount: parsedHistory[command.name] || 0,
      }))
      .filter((command) => command.usageCount > 0)
      .sort((commandA, commandB) => commandB.usageCount - commandA.usageCount)
      .slice(0, 5);
  }, [selectedProject, menuCommands]);

  const trackCommandUsage = useCallback(
    (command: SlashCommand) => {
      if (!selectedProject) {
        return;
      }

      const parsedHistory = readCommandHistory(selectedProject.projectId);
      parsedHistory[command.name] = (parsedHistory[command.name] || 0) + 1;
      saveCommandHistory(selectedProject.projectId, parsedHistory);
    },
    [selectedProject],
  );

  const insertCommandIntoInput = useCallback(
    (command: SlashCommand) => {
      const currentTextarea = textareaRef.current;
      const insertionStart = slashPosition >= 0
        ? slashPosition
        : currentTextarea?.selectionStart ?? input.length;
      const textBeforeCommand = input.slice(0, insertionStart);
      const textAfterCommandStart = input.slice(insertionStart);
      const spaceIndex = textAfterCommandStart.indexOf(' ');
      const textAfterCommand = slashPosition >= 0 && spaceIndex !== -1
        ? textAfterCommandStart.slice(spaceIndex).trimStart()
        : input.slice(currentTextarea?.selectionEnd ?? insertionStart);
      const separator = textBeforeCommand && !/\s$/.test(textBeforeCommand) ? ' ' : '';
      const newInput = `${textBeforeCommand}${separator}${command.name}${textAfterCommand ? ` ${textAfterCommand}` : ' '}`;

      setInput(newInput);
      resetCommandMenuState();

      window.requestAnimationFrame(() => {
        currentTextarea?.focus();
        const nextCursorPosition = `${textBeforeCommand}${separator}${command.name} `.length;
        currentTextarea?.setSelectionRange(nextCursorPosition, nextCursorPosition);
      });
    },
    [input, resetCommandMenuState, setInput, slashPosition, textareaRef],
  );

  const executeNonSkillCommand = useCallback(
    (command: SlashCommand) => {
      const executionResult = onExecuteCommand(command);
      if (isPromiseLike(executionResult)) {
        executionResult.then(
          () => {
            resetCommandMenuState();
          },
          () => {
            resetCommandMenuState();
            // Keep behavior silent; execution errors are handled by caller.
          },
        );
      } else {
        resetCommandMenuState();
      }
    },
    [onExecuteCommand, resetCommandMenuState],
  );

  const selectCommandFromKeyboard = useCallback(
    (command: SlashCommand) => {
      if (insertsIntoInput(command)) {
        insertCommandIntoInput(command);
        return;
      }

      executeNonSkillCommand(command);
    },
    [executeNonSkillCommand, insertCommandIntoInput],
  );

  const handleCommandSelect = useCallback(
    (command: SlashCommand | null, index: number, isHover: boolean) => {
      if (!command || !selectedProject) {
        return;
      }

      if (isHover) {
        setSelectedCommandIndex(index);
        return;
      }

      trackCommandUsage(command);
      if (insertsIntoInput(command)) {
        insertCommandIntoInput(command);
        return;
      }

      executeNonSkillCommand(command);
    },
    [selectedProject, trackCommandUsage, insertCommandIntoInput, executeNonSkillCommand],
  );

  const handleToggleCommandMenu = useCallback((kind: CommandMenuKind) => {
    // 다른 종류가 열려 있으면 닫지 않고 바꿔 보인다.
    setShowCommandMenu(!showCommandMenu || commandMenuKind !== kind);
    setCommandMenuKind(kind);
    setCommandQuery('');
    setSelectedCommandIndex(-1);
    textareaRef.current?.focus();
  }, [commandMenuKind, showCommandMenu, textareaRef]);

  const handleCommandInputChange = useCallback(
    (newValue: string, cursorPos: number) => {
      if (!newValue.trim()) {
        resetCommandMenuState();
        return;
      }

      const textBeforeCursor = newValue.slice(0, cursorPos);
      const backticksBefore = (textBeforeCursor.match(/```/g) || []).length;
      const inCodeBlock = backticksBefore % 2 === 1;

      if (inCodeBlock) {
        resetCommandMenuState();
        return;
      }

      // Match / at start of input OR after whitespace, capturing the /word up to cursor.
      const slashPattern = /(?:^|\s)(\/\S*)$/;
      const match = textBeforeCursor.match(slashPattern);

      if (!match) {
        resetCommandMenuState();
        return;
      }

      // Compute actual position of / in the full input string.
      const slashPos = match.index! + (match[0].length - match[1].length);
      const query = match[1].slice(1); // strip leading /

      setSlashPosition(slashPos);
      setCommandMenuKind('all');
      setShowCommandMenu(true);
      setSelectedCommandIndex(-1);

      clearCommandQueryTimer();
      commandQueryTimerRef.current = window.setTimeout(() => {
        setCommandQuery(query);
      }, COMMAND_QUERY_DEBOUNCE_MS);
    },
    [resetCommandMenuState, clearCommandQueryTimer],
  );

  const handleCommandMenuKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!showCommandMenu) {
        return false;
      }

      if (!filteredCommands.length) {
        if (event.key === 'Escape') {
          event.preventDefault();
          resetCommandMenuState();
          return true;
        }
        return false;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        setSelectedCommandIndex((previousIndex) =>
          previousIndex < filteredCommands.length - 1 ? previousIndex + 1 : 0,
        );
        return true;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        setSelectedCommandIndex((previousIndex) =>
          previousIndex > 0 ? previousIndex - 1 : filteredCommands.length - 1,
        );
        return true;
      }

      if (event.key === 'Tab' || event.key === 'Enter') {
        event.preventDefault();
        if (selectedCommandIndex >= 0) {
          selectCommandFromKeyboard(filteredCommands[selectedCommandIndex]);
        } else if (filteredCommands.length > 0) {
          selectCommandFromKeyboard(filteredCommands[0]);
        }
        return true;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        resetCommandMenuState();
        return true;
      }

      return false;
    },
    [showCommandMenu, filteredCommands, resetCommandMenuState, selectCommandFromKeyboard, selectedCommandIndex],
  );

  useEffect(
    () => () => {
      clearCommandQueryTimer();
    },
    [clearCommandQueryTimer],
  );

  return {
    slashCommands,
    commandMenuKind,
    isLoadingSkills: Boolean(projectId) && skillCommands === null,
    filteredCommands,
    frequentCommands,
    commandQuery,
    showCommandMenu,
    selectedCommandIndex,
    resetCommandMenuState,
    handleCommandSelect,
    handleToggleCommandMenu,
    handleCommandInputChange,
    handleCommandMenuKeyDown,
  };
}
