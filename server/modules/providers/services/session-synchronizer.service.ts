import path from 'node:path';
import { access } from 'node:fs/promises';

import { appConfigDb, scanStateDb, sessionsDb } from '@/modules/database/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { claudeAccountService } from '@/modules/providers/services/claude-account.service.js';
import type { LLMProvider } from '@/shared/types.js';
import { getClaudeHomeDirectory, isPathInsideDirectory } from '@/shared/utils.js';

/**
 * Remembers which Claude config directory the index was last built from, so a
 * change to `CLAUDE_CONFIG_DIR` can be detected across restarts.
 */
const CLAUDE_HOME_CONFIG_KEY = 'claude_home_directory';

type SessionSynchronizeResult = {
  processedByProvider: Record<LLMProvider, number>;
  /** Indexed sessions dropped because their transcript file no longer exists. */
  prunedOrphans: number;
  failures: string[];
};

const pathExists = async (target: string): Promise<boolean> => {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
};

/**
 * Removes indexed sessions whose transcript file has disappeared from disk.
 *
 * Nothing else deletes these rows: the synchronizers only ever upsert, and the
 * watcher reacts to `add`/`change` but not `unlink`. A transcript removed by
 * hand — or written by a test run that pointed at the real `~/.claude` — left a
 * permanent sidebar entry that opened an empty "Untitled" session.
 *
 * A row is only dropped when its *containing directory* still exists. That
 * keeps an unmounted or not-yet-created home from being read as "every
 * transcript was deleted" and wiping the whole index.
 *
 * Claude rows are additionally dropped when their transcript lives outside
 * every known Claude config directory (`claudeAccountService
 * .listKnownConfigHomeDirectories()` — the active root, plus every registered
 * account's directory once two or more are registered). A session can run
 * under any registered account, not just the process-wide active one, so
 * checking only the active root would prune rows for every other account on
 * the very next sync. Only the database row is removed — the transcript file
 * itself is never touched, so re-activating that root re-indexes those
 * sessions.
 */
const pruneOrphanedSessions = async (): Promise<number> => {
  const knownDirectoryExists = new Map<string, boolean>();
  let pruned = 0;

  const claudeHome = getClaudeHomeDirectory();
  // Same reasoning as the per-row directory guard: a `CLAUDE_CONFIG_DIR` that
  // points somewhere unmounted or not yet created must not be read as "every
  // Claude session belongs to the wrong root".
  const activeClaudeRootExists = await pathExists(path.join(claudeHome, 'projects'));
  const knownClaudeRoots = claudeAccountService.listKnownConfigHomeDirectories();

  for (const { session_id: sessionId, provider, jsonl_path: jsonlPath } of sessionsDb.getSessionsWithTranscriptPath()) {
    if (
      provider === 'claude'
      && activeClaudeRootExists
      && !knownClaudeRoots.some((root) => isPathInsideDirectory(jsonlPath, root))
    ) {
      if (sessionsDb.deleteSessionById(sessionId)) {
        pruned += 1;
      }
      continue;
    }

    if (await pathExists(jsonlPath)) {
      continue;
    }

    const directory = path.dirname(jsonlPath);
    let directoryExists = knownDirectoryExists.get(directory);
    if (directoryExists === undefined) {
      directoryExists = await pathExists(directory);
      knownDirectoryExists.set(directory, directoryExists);
    }

    if (!directoryExists) {
      continue;
    }

    if (sessionsDb.deleteSessionById(sessionId)) {
      pruned += 1;
    }
  }

  return pruned;
};

/**
 * The scan that every `synchronizeSessions()` caller shares while it runs.
 *
 * Opening the UI fires `/api/projects` and `/api/projects/archived` at once,
 * and each used to start its own full provider scan from the same
 * `last_scanned_at` cursor: identical work over identical transcripts,
 * contending for the same synchronous SQLite writes and doubling how long the
 * sidebar sits on its loading screen. Callers that arrive while a scan is
 * already running now await that scan instead of starting another.
 */
let inFlightSynchronization: Promise<SessionSynchronizeResult> | null = null;

/**
 * Runs all provider synchronizers and updates scan_state.last_scanned_at.
 */
async function runSessionSynchronization(): Promise<SessionSynchronizeResult> {
  // An incremental scan only looks at files created after the stored cursor, so
  // transcripts that already existed in a newly configured Claude root would
  // never be indexed. Whenever the set of known roots changes — the active
  // `CLAUDE_CONFIG_DIR`, or the registered account list (a newly added account
  // may have pre-existing transcripts older than the cursor) — the cursor is
  // ignored once and every provider is rescanned in full.
  const knownClaudeHomes = claudeAccountService.listKnownConfigHomeDirectories();
  const claudeHomesKey = JSON.stringify([...knownClaudeHomes].sort());
  const claudeHomeChanged = appConfigDb.get(CLAUDE_HOME_CONFIG_KEY) !== claudeHomesKey;
  const lastScanAt = claudeHomeChanged ? null : scanStateDb.getLastScannedAt();
  const scanBoundary = new Date();
  const processedByProvider: Record<LLMProvider, number> = {
    claude: 0,
    codex: 0,
    cursor: 0,
    opencode: 0,
  };
  const failures: string[] = [];

  const results = await Promise.allSettled(
    providerRegistry.listProviders().map(async (provider) => ({
      provider: provider.id,
      processed: await provider.sessionSynchronizer.synchronize(lastScanAt ?? undefined),
    }))
  );

  for (const result of results) {
    if (result.status === 'fulfilled') {
      processedByProvider[result.value.provider] = result.value.processed;
      continue;
    }

    const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
    failures.push(reason);
  }

  // Pruning is skipped after a partial sync: a provider that just failed may
  // not have re-indexed transcripts it would otherwise have re-created.
  const prunedOrphans = failures.length === 0 ? await pruneOrphanedSessions() : 0;

  if (failures.length === 0) {
    scanStateDb.updateLastScannedAt(scanBoundary);
    // Recorded only after a clean pass, so a failed sync retries the full
    // rescan on the next run instead of leaving the new root half-indexed.
    if (claudeHomeChanged) {
      appConfigDb.set(CLAUDE_HOME_CONFIG_KEY, claudeHomesKey);
    }
  } else {
    console.warn(
      `[Sessions] Skipping scan_state cursor advance because ${failures.length} provider sync(s) failed.`,
    );
  }

  return {
    processedByProvider,
    prunedOrphans,
    failures,
  };
}

/**
 * Orchestrates provider-specific session indexers and indexed-session lifecycle operations.
 */
export const sessionSynchronizerService = {
  /**
   * Scans every provider for new or changed sessions, coalescing concurrent
   * callers onto a single scan.
   */
  async synchronizeSessions(): Promise<SessionSynchronizeResult> {
    if (inFlightSynchronization) {
      return inFlightSynchronization;
    }

    inFlightSynchronization = runSessionSynchronization().finally(() => {
      inFlightSynchronization = null;
    });

    return inFlightSynchronization;
  },

  /**
   * Indexes one provider artifact file without running a full provider rescan.
   */
  async synchronizeProviderFile(
    provider: LLMProvider,
    filePath: string
  ): Promise<{ provider: LLMProvider; indexed: boolean; sessionId: string | null }> {
    const resolvedProvider = providerRegistry.resolveProvider(provider);
    const sessionId = await resolvedProvider.sessionSynchronizer.synchronizeFile(filePath);
    return {
      provider,
      indexed: Boolean(sessionId),
      sessionId,
    };
  },
};
