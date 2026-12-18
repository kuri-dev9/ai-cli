import {
  ArrowUpCircle,
  Globe,
  Bell,
  Bot,
  GitBranch,
  Palette,
  Plug,
  Send,
  Sparkles,
} from 'lucide-react';
import type { ComponentType } from 'react';

import type { FileStatusCode, LLMProvider, McpProvider, McpScope, McpTransport, ProviderConnectionTone, SettingsMainTab } from '@/shared/types';
import type { UserPreferenceKey } from '@/shared/userSettings';

/** The four buckets the git changes view sorts working-tree files into. */
type GitStatusFileGroup = 'modified' | 'added' | 'deleted' | 'untracked';

//----------------- BRANDING ------------

/**
 * Font stack used to render the CloudCLI wordmark consistently wherever the brand name
 * appears as text. Apply it inline so the wordmark does not inherit a themed font.
 */
export const CLOUDCLI_WORDMARK_FONT_FAMILY =
  'ui-sans-serif, system-ui, sans-serif, Apple Color Emoji, Segoe UI Emoji, Segoe UI Symbol, Noto Color Emoji';

// ---------------------------

//----------------- APPLICATION VERSION ------------

/**
 * Version of the installed package, baked into the client bundle at build time.
 * Compare it with the version reported by `/health` to detect a package that was
 * updated without restarting the server. Empty outside a Vite build (for example
 * under the `tsx` test runner), where no build-time value is injected.
 */
export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '';

/**
 * GitHub repository whose latest release drives the "update available" notice.
 * This is our fork, not upstream `siteboon/claudecodeui`: the in-app update only
 * pulls from this checkout's origin, so an upstream release could never be installed
 * by it. Publish a release here with a tag newer than `package.json` to notify users.
 */
export const UPDATE_RELEASE_REPO = { owner: 'kuri-dev9', repo: 'ai-cli' } as const;

// ---------------------------

//----------------- SETTINGS NAVIGATION ------------

/** Shape of one entry in `SETTINGS_MAIN_TABS`; only that constant needs it. */
type SettingsMainTabMeta = {
  id: SettingsMainTab;
  label: string;
  keywords: string;
  icon: ComponentType<{ className?: string }>;
};

/**
 * The settings tabs the command palette offers as "open settings" commands. Keep it to the tabs
 * that SettingsSidebar lists, so the palette does not open a page the menu leaves out.
 */
export const SETTINGS_MAIN_TABS: SettingsMainTabMeta[] = [
  { id: 'agents', label: 'Agents', keywords: 'agents subagents claude code', icon: Bot },
  { id: 'appearance', label: 'Appearance', keywords: 'appearance theme dark light language charts graph', icon: Palette },
  { id: 'skills', label: 'Skills', keywords: 'skills skill claude codex', icon: Sparkles },
  { id: 'git', label: 'Git', keywords: 'git github commits', icon: GitBranch },
  { id: 'notifications', label: 'Notifications', keywords: 'notifications alerts push', icon: Bell },
  { id: 'telegram', label: 'Telegram', keywords: 'telegram bot bridge chat', icon: Send },
  { id: 'plugins', label: 'Plugins', keywords: 'plugins extensions integrations', icon: Plug },
  { id: 'remote', label: 'Remote access', keywords: 'remote tunnel cloudflared external 외부 연결 터널', icon: Globe },
  { id: 'update', label: 'Update', keywords: 'update version upgrade release 업데이트 버전', icon: ArrowUpCircle },
];

// ---------------------------

//----------------- CHAT REASONING EFFORT ------------

/**
 * Sentinel effort value meaning "use whatever the model defaults to". The composer's model
 * menu renders it as the first choice and the provider state treats it as "no explicit effort".
 */
export const DEFAULT_EFFORT_VALUE = 'default';

// ---------------------------

//----------------- FILE UPLOAD LIMITS ------------

/** Largest single file the upload endpoint accepts, in megabytes. Source of truth for the two derived limits below. */
export const MAX_FILE_UPLOAD_SIZE_MB = 200;

/** `MAX_FILE_UPLOAD_SIZE_MB` in bytes, for comparing against `File.size` before uploading. */
export const MAX_FILE_UPLOAD_SIZE_BYTES = MAX_FILE_UPLOAD_SIZE_MB * 1024 * 1024;

/** Human-readable form of the size limit, shown in the file tree header and in upload errors. */
export const MAX_FILE_UPLOAD_SIZE_LABEL = `${MAX_FILE_UPLOAD_SIZE_MB}MB`;

// ---------------------------

//----------------- GIT CHANGE GROUPS ------------

/** Shape of one entry in `FILE_STATUS_GROUPS`; only that constant needs it. */
type GitStatusGroupEntry = {
  key: GitStatusFileGroup;
  status: FileStatusCode;
};

/**
 * The order in which the git changes view groups files, and the status code each group holds.
 * Both the change list and the status-grouping helper iterate it so the two stay aligned.
 */
export const FILE_STATUS_GROUPS: GitStatusGroupEntry[] = [
  { key: 'modified', status: 'M' },
  { key: 'added', status: 'A' },
  { key: 'deleted', status: 'D' },
  { key: 'untracked', status: 'U' },
];

// ---------------------------

//----------------- MCP SERVER CAPABILITIES ------------

/** Display name for each provider that can host MCP servers, used in headings and buttons. */
export const MCP_PROVIDER_NAMES: Record<McpProvider, string> = {
  claude: 'Claude',
  cursor: 'Cursor',
  codex: 'Codex',
  opencode: 'OpenCode',
};

/** Scopes each provider can install an MCP server into; drives the scope selector and validation. */
export const MCP_SUPPORTED_SCOPES: Record<McpProvider, McpScope[]> = {
  claude: ['user', 'project', 'local'],
  cursor: ['user', 'project'],
  codex: ['user', 'project'],
  opencode: ['user', 'project'],
};

/** Transports each provider can talk to an MCP server over; drives the transport selector and validation. */
export const MCP_SUPPORTED_TRANSPORTS: Record<McpProvider, McpTransport[]> = {
  claude: ['stdio', 'http', 'sse'],
  cursor: ['stdio', 'http'],
  codex: ['stdio', 'http'],
  opencode: ['stdio', 'http'],
};

/** Transports offered when configuring a global (provider-agnostic) MCP server. */
export const MCP_GLOBAL_SUPPORTED_TRANSPORTS: McpTransport[] = ['stdio', 'http'];

/**
 * 서버가 MCP 서버의 입력 요청(elicitation)을 승인 요청으로 보낼 때 붙이는 도구 이름.
 * 승인 배너는 이 이름으로 입력 패널을 띄우고, 입력창은 질문 때처럼 비켜 주며,
 * 알림은 질문으로 다룬다. 서버 claude-runtime.provider.js 의 같은 이름과 맞춰야 한다.
 */
export const MCP_ELICITATION_TOOL_NAME = 'McpElicitation';

/** Whether a provider honours an MCP server's working-directory setting; the form hides the field when it does not. */
export const MCP_SUPPORTS_WORKING_DIRECTORY: Record<McpProvider, boolean> = {
  claude: false,
  cursor: false,
  codex: true,
  opencode: false,
};

// ---------------------------

//----------------- QUICK SETTINGS PANEL ROWS ------------

/**
 * Class list for one row in the quick settings panel. Shared so plain rows and the clickable
 * toggle row (which appends `cursor-pointer`) stay visually identical.
 */
export const SETTING_ROW_CLASS =
  'flex items-center justify-between p-3 rounded-lg bg-muted/60 hover:bg-accent transition-colors border border-transparent hover:border-border';

// ---------------------------

//----------------- TERMINAL TIMING ------------

/**
 * Delay before the terminal is measured and fitted after it is attached. Gives the browser one
 * layout pass so the initial fit and the resize message sent to the backend use real dimensions.
 */
export const TERMINAL_INIT_DELAY_MS = 100;

// ---------------------------

//----------------- CODE EDITOR DISPLAY SETTINGS ------------

/**
 * The four localStorage keys the code-editor display settings used to live
 * under, kept only so `userSettings` can migrate an existing install onto the
 * stored `codeEditorSettings` preference. Nothing writes them any more.
 */
export const CODE_EDITOR_STORAGE_KEYS = {
  wordWrap: 'codeEditorWordWrap',
  showMinimap: 'codeEditorShowMinimap',
  lineNumbers: 'codeEditorLineNumbers',
  fontSize: 'codeEditorFontSize',
} as const;

/**
 * Values applied when a code-editor setting has never been written. These are
 * the editor's own historical defaults; the settings dialog used to carry its
 * own copy with a different fontSize, so merely opening it rewrote the user's
 * editor font.
 */
export const CODE_EDITOR_DEFAULTS = {
  wordWrap: false,
  showMinimap: true,
  lineNumbers: true,
  fontSize: '12',
} as const;


// ---------------------------

//----------------- PROVIDER TOOL SETTINGS STORAGE ------------

/**
 * Per-provider preference key holding that provider's tool-permission
 * settings, sent with every `chat.send`.
 *
 * `opencode` intentionally maps to its own key even though no settings UI
 * writes it yet: without the entry the lookup would fall through to Claude's
 * key and OpenCode sessions would silently inherit Claude's `skipPermissions`.
 */
export const PROVIDER_PERMISSION_PREFERENCE_KEYS: Record<LLMProvider, UserPreferenceKey> = {
  claude: 'claudePermissions',
  cursor: 'cursorPermissions',
  codex: 'codexPermissions',
  opencode: 'opencodePermissions',
};

// ---------------------------

//----------------- PROVIDER CONNECTION COLOURS ------------

/** The Tailwind classes one connection state paints, shared by every surface that shows it. */
type ProviderConnectionToneStyle = {
  /** Card background and border. */
  cardClass: string;
  /** Headings inside the card. */
  titleClass: string;
  /** Body text inside the card. */
  textClass: string;
  /** The status badge. */
  badgeClass: string;
  /** The small status dot next to a provider's name. */
  dotClass: string;
};

/**
 * One colour per connection state, not per provider.
 *
 * The agents settings screen used to paint each CLI in its own hue (Claude
 * blue, Cursor purple, Codex grey), so switching tabs changed the colour of an
 * unchanged connection and read as a change in status. Look the colours up by
 * `ProviderConnectionTone` instead — green means connected, red means something
 * is wrong, and muted means not connected or not yet known, on every tab.
 * `checking` deliberately shares the muted colours: nothing is being claimed
 * until the check returns.
 */
export const PROVIDER_CONNECTION_TONES: Record<ProviderConnectionTone, ProviderConnectionToneStyle> = {
  connected: {
    cardClass: 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-800',
    titleClass: 'text-emerald-900 dark:text-emerald-100',
    textClass: 'text-emerald-700 dark:text-emerald-300',
    badgeClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
    dotClass: 'bg-emerald-500',
  },
  disconnected: {
    cardClass: 'bg-muted/30 border-border',
    titleClass: 'text-foreground',
    textClass: 'text-muted-foreground',
    badgeClass: 'bg-muted text-muted-foreground',
    dotClass: 'bg-muted-foreground/50',
  },
  checking: {
    cardClass: 'bg-muted/30 border-border',
    titleClass: 'text-foreground',
    textClass: 'text-muted-foreground',
    badgeClass: 'bg-muted text-muted-foreground',
    dotClass: 'bg-muted-foreground/50',
  },
  error: {
    cardClass: 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800',
    titleClass: 'text-red-900 dark:text-red-100',
    textClass: 'text-red-700 dark:text-red-300',
    badgeClass: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
    dotClass: 'bg-red-500',
  },
};

// ---------------------------

//----------------- TEAM ROOMS ------------

/**
 * Most members (host and roster included) a team room accepts; the invite
 * controls disable themselves at this count. Mirrors the server's ROOM_FULL
 * limit. Roster members cost nothing until they are called, so the room holds
 * many more of them than it used to hold residents.
 */
export const ROOM_MAX_PARTICIPANTS = 10;

/** Providers that can be invited into a team room, in the order the invite modal lists them. */
export const ROOM_INVITABLE_PROVIDERS = ['claude', 'codex'] as const;

//----------------- SKILLS ------------

/** Dispatched on `window` after a skill is created, changed or deleted, so an open chat reloads its skill menu. */
export const SKILLS_CHANGED_EVENT = 'skills:changed';

//----------------- SPEAKER COLOURS ------------

/**
 * Colours by participant position (host first): name dot and text, chip ring,
 * the bar down the side of that participant's reply cards, and the wash behind
 * their `@name` in the composer. The wash is heavier than the chip's own fill —
 * it sits behind live text rather than beside it, so a tint that reads fine on
 * a chip disappears there.
 *
 * There are more of these than a room can hold members, so two participants
 * never share a colour. Neighbouring entries are kept far apart in hue as well,
 * since positions are handed out in order and adjacent chips sit side by side.
 * The chat module also colours messages that arrive from another conversation
 * with these, picked by that conversation's address.
 *
 * Every class is written out in full: Tailwind only ships the ones it can see
 * in the source, so a built-up `bg-${name}-500` would come out unstyled.
 */
export const SPEAKER_COLORS = [
  { dot: 'bg-sky-500', text: 'text-sky-700 dark:text-sky-300', ring: 'border-sky-500/40 bg-sky-500/10', bar: 'border-l-sky-500/70', mention: 'bg-sky-500/30 dark:bg-sky-400/30' },
  { dot: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-300', ring: 'border-amber-500/40 bg-amber-500/10', bar: 'border-l-amber-500/70', mention: 'bg-amber-500/30 dark:bg-amber-400/30' },
  { dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-300', ring: 'border-emerald-500/40 bg-emerald-500/10', bar: 'border-l-emerald-500/70', mention: 'bg-emerald-500/30 dark:bg-emerald-400/30' },
  { dot: 'bg-violet-500', text: 'text-violet-700 dark:text-violet-300', ring: 'border-violet-500/40 bg-violet-500/10', bar: 'border-l-violet-500/70', mention: 'bg-violet-500/30 dark:bg-violet-400/30' },
  { dot: 'bg-rose-500', text: 'text-rose-700 dark:text-rose-300', ring: 'border-rose-500/40 bg-rose-500/10', bar: 'border-l-rose-500/70', mention: 'bg-rose-500/30 dark:bg-rose-400/30' },
  { dot: 'bg-cyan-500', text: 'text-cyan-700 dark:text-cyan-300', ring: 'border-cyan-500/40 bg-cyan-500/10', bar: 'border-l-cyan-500/70', mention: 'bg-cyan-500/30 dark:bg-cyan-400/30' },
  { dot: 'bg-lime-500', text: 'text-lime-700 dark:text-lime-300', ring: 'border-lime-500/40 bg-lime-500/10', bar: 'border-l-lime-500/70', mention: 'bg-lime-500/30 dark:bg-lime-400/30' },
  { dot: 'bg-fuchsia-500', text: 'text-fuchsia-700 dark:text-fuchsia-300', ring: 'border-fuchsia-500/40 bg-fuchsia-500/10', bar: 'border-l-fuchsia-500/70', mention: 'bg-fuchsia-500/30 dark:bg-fuchsia-400/30' },
  { dot: 'bg-orange-500', text: 'text-orange-700 dark:text-orange-300', ring: 'border-orange-500/40 bg-orange-500/10', bar: 'border-l-orange-500/70', mention: 'bg-orange-500/30 dark:bg-orange-400/30' },
  { dot: 'bg-teal-500', text: 'text-teal-700 dark:text-teal-300', ring: 'border-teal-500/40 bg-teal-500/10', bar: 'border-l-teal-500/70', mention: 'bg-teal-500/30 dark:bg-teal-400/30' },
  { dot: 'bg-indigo-500', text: 'text-indigo-700 dark:text-indigo-300', ring: 'border-indigo-500/40 bg-indigo-500/10', bar: 'border-l-indigo-500/70', mention: 'bg-indigo-500/30 dark:bg-indigo-400/30' },
  { dot: 'bg-pink-500', text: 'text-pink-700 dark:text-pink-300', ring: 'border-pink-500/40 bg-pink-500/10', bar: 'border-l-pink-500/70', mention: 'bg-pink-500/30 dark:bg-pink-400/30' },
];
