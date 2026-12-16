import path from 'node:path';
import { readFile } from 'node:fs/promises';

import { sessionsDb } from '@/modules/database/index.js';
import { claudeAccountService } from '@/modules/providers/services/claude-account.service.js';
import {
  buildLookupMap,
  extractFirstValidJsonlData,
  findFilesRecursivelyCreatedAfter,
  getClaudeHomeDirectory,
  isPathInsideDirectory,
  normalizeSessionName,
  readFileTimestamps,
} from '@/shared/utils.js';
import type { IProviderSessionSynchronizer } from '@/shared/interfaces.js';

type ParsedSession = {
  sessionId: string;
  projectPath: string;
  sessionName?: string;
};

/**
 * Session indexer for Claude transcript artifacts.
 */
export class ClaudeSessionSynchronizer implements IProviderSessionSynchronizer {
  private readonly provider = 'claude' as const;

  /**
   * Resolved per access rather than captured once, because `CLAUDE_CONFIG_DIR`
   * decides this root and a field would freeze whatever value existed when the
   * provider registry was first imported.
   */
  private get claudeHome(): string {
    return getClaudeHomeDirectory();
  }

  /**
   * Every Claude home this process must look under — the active root plus,
   * once two or more accounts are registered, every registered account's
   * directory (`claude-account.service.ts`). A session can run under any
   * registered account's `CLAUDE_CONFIG_DIR`, not just the process-wide
   * active one, so scanning/resolving against only the active root would
   * leave those sessions' transcripts undiscovered forever.
   */
  private get knownHomes(): string[] {
    return claudeAccountService.listKnownConfigHomeDirectories();
  }

  /** Which known home a transcript path actually lives under, for picking the right `history.jsonl`. */
  private resolveHomeForFile(filePath: string): string {
    return this.knownHomes.find((home) => isPathInsideDirectory(filePath, home)) ?? this.claudeHome;
  }

  /**
   * Returns true when a JSONL file is a subagent transcript or tool result
   * rather than a top-level session.
   *
   * Claude stores subagent transcripts under a `subagents/` directory and
   * tool results under a `tool-results/` directory, e.g.
   * `<claude-home>/projects/<encoded-cwd>/<session-id>/subagents/agent-<id>.jsonl`.
   * Those files repeat the parent session's `sessionId`, so indexing them as
   * standalone sessions overwrites the parent row's `jsonl_path` and corrupts
   * the main session record. The recursive scan in `synchronize()` reaches
   * them, so both entry points must skip them.
   */
  private isSubagentTranscript(filePath: string): boolean {
    const pathParts = path.normalize(filePath).split(path.sep);
    return pathParts.includes('subagents') || pathParts.includes('tool-results');
  }

  /**
   * Scans every known Claude config directory's `projects/` folder — not just
   * the active one — and upserts discovered sessions into DB.
   */
  async synchronize(since?: Date): Promise<number> {
    let processed = 0;

    for (const home of this.knownHomes) {
      const nameMap = await buildLookupMap(path.join(home, 'history.jsonl'), 'sessionId', 'display');
      const files = await findFilesRecursivelyCreatedAfter(
        path.join(home, 'projects'),
        '.jsonl',
        since ?? null
      );

      for (const filePath of files) {
        if (this.isSubagentTranscript(filePath)) {
          continue;
        }

        const parsed = await this.processSessionFile(filePath, nameMap);
        if (!parsed) {
          continue;
        }

        const timestamps = await readFileTimestamps(filePath);
        const sessionId = sessionsDb.createSession(
          parsed.sessionId,
          this.provider,
          parsed.projectPath,
          parsed.sessionName,
          timestamps.createdAt,
          timestamps.updatedAt,
          filePath
        );
        this.linkAccount(sessionId, filePath);
        processed += 1;
      }
    }

    return processed;
  }

  /**
   * Parses and upserts one Claude session JSONL file.
   */
  async synchronizeFile(filePath: string): Promise<string | null> {
    if (!filePath.endsWith('.jsonl')) {
      return null;
    }
    if (this.isSubagentTranscript(filePath)) {
      return null;
    }

    const home = this.resolveHomeForFile(filePath);
    const nameMap = await buildLookupMap(path.join(home, 'history.jsonl'), 'sessionId', 'display');
    const parsed = await this.processSessionFile(filePath, nameMap);
    if (!parsed) {
      return null;
    }

    const timestamps = await readFileTimestamps(filePath);
    const sessionId = sessionsDb.createSession(
      parsed.sessionId,
      this.provider,
      parsed.projectPath,
      parsed.sessionName,
      timestamps.createdAt,
      timestamps.updatedAt,
      filePath
    );
    this.linkAccount(sessionId, filePath);
    return sessionId;
  }

  /**
   * 기록이 등록된 계정의 집에 있으면 그 계정으로 이어 가게 적어 둔다. 이것이 없으면
   * 연결을 끊었다 다시 붙인 로컬 모델의 대화가 기본 계정으로 돌아, 앞 기록을 못 찾는다.
   */
  private linkAccount(sessionId: string, filePath: string): void {
    const account = claudeAccountService.listAccounts().find(({ configDir }) => (
      configDir && isPathInsideDirectory(filePath, configDir)
    ));
    if (account && !claudeAccountService.resolveAccount(sessionsDb.getSessionById(sessionId)?.claude_account_id)) {
      sessionsDb.setSessionClaudeAccount(sessionId, account.id);
    }
  }

  /**
   * Extracts session metadata from one Claude JSONL session file.
   */
  private async processSessionFile(
    filePath: string,
    nameMap: Map<string, string>
  ): Promise<ParsedSession | null> {
    const parsed = await extractFirstValidJsonlData(filePath, (rawData) => {
      const data = rawData as Record<string, unknown>;
      const sessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined;
      const projectPath = typeof data.cwd === 'string' ? data.cwd : undefined;

      if (!sessionId || !projectPath) {
        return null;
      }

      return {
        sessionId,
        projectPath,
      };
    });

    if (!parsed) {
      return null;
    }

    // A transcript a session has left behind — today, the original of a
    // conversation moved to another project — stays on disk on purpose but is
    // nobody's conversation any more. Re-indexing it would put the moved
    // conversation back in its old project as a second sidebar entry.
    if (sessionsDb.isProviderSessionSuperseded(parsed.sessionId, this.provider)) {
      return null;
    }

    // App-created sessions are keyed by an app id, so disk-discovered provider
    // ids must be resolved through the provider-id mapping first.
    const existingSession = sessionsDb.getSessionByProviderSessionId(parsed.sessionId)
      ?? sessionsDb.getSessionById(parsed.sessionId);
    const existingSessionName = existingSession?.custom_name;
    if (existingSessionName && existingSessionName !== 'Untitled Claude Session') {
      return {
        ...parsed,
        sessionName: normalizeSessionName(existingSessionName, 'Untitled Claude Session'),
      };
    }

    let sessionName = nameMap.get(parsed.sessionId);
    if (!sessionName) {
      sessionName = await this.extractSessionAiTitleFromEnd(filePath, parsed.sessionId);
    }

    return {
      ...parsed,
      sessionName: normalizeSessionName(sessionName, 'Untitled Claude Session'),
    };
  }

  private async extractSessionAiTitleFromEnd(
    filePath: string,
    sessionId: string
  ): Promise<string | undefined> {
    try {
      const content = await readFile(filePath, 'utf8');
      const lines = content.split(/\r?\n/);

      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const line = lines[index]?.trim();
        if (!line) {
          continue;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          continue;
        }

        const data = parsed as Record<string, unknown>;
        const eventType = typeof data.type === 'string' ? data.type : undefined;
        const eventSessionId = typeof data.sessionId === 'string' ? data.sessionId : undefined;
        const aiTitle = typeof data.aiTitle === 'string' ? data.aiTitle : undefined;
        const lastPrompt = typeof data.lastPrompt === 'string' ? data.lastPrompt : undefined;
        const claudeRenamedTitle = typeof data.customTitle === 'string' ? data.customTitle : undefined;

        if (
          (eventType === 'ai-title' && eventSessionId === sessionId && aiTitle?.trim()) ||
          (eventType === 'last-prompt' && eventSessionId === sessionId && lastPrompt?.trim()) ||
          (eventType === "custom-title" && eventSessionId === sessionId && claudeRenamedTitle?.trim())
        ) {
          return aiTitle || lastPrompt || claudeRenamedTitle;
        }
      }
    } catch {
      // Ignore missing/unreadable files so sync can continue.
    }

    return undefined;
  }
}
