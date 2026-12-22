import { stat, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  resolveOpenCodeDataDirectory,
  resolveOpenCodeDatabasePath
} from '../opencode/opencode-data-directory'
import type { OpenCodeUsageProcessedDatabase } from './types'

type OpenCodeDatabaseOverride = {
  isConfigured: boolean
  path: string | null
}

function getOpenCodeDatabaseOverride(environment: NodeJS.ProcessEnv): OpenCodeDatabaseOverride {
  const raw = environment.OPENCODE_DB?.trim()
  if (!raw) {
    return { isConfigured: false, path: null }
  }
  return {
    isConfigured: true,
    path: resolveOpenCodeDatabasePath(environment)
  }
}

// Why gated: the AI Vault's primary OpenCode source delegates here from inside
// its discovery fan-out, so a UNC data dir or a UNC OPENCODE_DB on a stalled
// distro would otherwise hang the whole scan on a raw syscall (STA-4049).
export async function listOpenCodeDatabases(
  /** Every other stat/readdir failure, including ENOENT; also read as an empty list. */
  onFsError?: (path: string, error: unknown) => void,
  signal?: AbortSignal,
  environment: NodeJS.ProcessEnv = process.env
): Promise<string[]> {
  const dataDirectory = resolveOpenCodeDataDirectory(environment)
  const databaseOverride = getOpenCodeDatabaseOverride(environment)
  if (databaseOverride.isConfigured) {
    if (!databaseOverride.path) {
      return []
    }
    try {
      return (await stat(databaseOverride.path)).isFile() ? [databaseOverride.path] : []
    } catch (error) {
      signal?.throwIfAborted()
      reportFailure(databaseOverride.path, error, onFsError)
      return []
    }
  }

  return listOpenCodeDatabasesInDirectory(dataDirectory, signal, onFsError)
}

export async function listOpenCodeDatabasesInDirectory(
  dataDirectory: string,
  signal?: AbortSignal,
  onFsError?: (path: string, error: unknown) => void
): Promise<string[]> {
  try {
    const entries = await readdir(dataDirectory, { withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && /^opencode(?:-[A-Za-z0-9_.-]+)?\.db$/.test(entry.name))
      .map((entry) => join(dataDirectory, entry.name))
      .sort()
  } catch (error) {
    signal?.throwIfAborted()
    reportFailure(dataDirectory, error, onFsError)
    return []
  }
}

function reportFailure(
  path: string,
  error: unknown,
  onFsError?: (path: string, error: unknown) => void
): void {
  onFsError?.(path, error)
}

export function compareOpenCodeClaimPriority(left: string, right: string): number {
  // Why: the canonical opencode.db is the live database; it must claim
  // duplicated sessions ahead of stale sibling copies. Remaining ties use
  // path order so ownership is deterministic across rescans.
  const leftRank = basename(left).toLowerCase() === 'opencode.db' ? 0 : 1
  const rightRank = basename(right).toLowerCase() === 'opencode.db' ? 0 : 1
  if (leftRank !== rightRank) {
    return leftRank - rightRank
  }
  return left < right ? -1 : left > right ? 1 : 0
}

export async function getProcessedDatabaseInfo(
  dbPath: string
): Promise<OpenCodeUsageProcessedDatabase> {
  const dbStat = await stat(dbPath)
  return {
    path: dbPath,
    mtimeMs: dbStat.mtimeMs,
    size: dbStat.size
  }
}
