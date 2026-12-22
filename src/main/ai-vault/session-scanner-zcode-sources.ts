import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AiVaultScanIssue } from '../../shared/ai-vault-types'
import { throwIfSignalAborted } from '../../shared/abort-signal-reason'
import { listZcodeSqliteSessionsViaWorker } from './session-scanner-opencode-sqlite-worker-spawn'
import type { AiVaultScanOptions, SessionFileDiscovery } from './session-scanner-types'
import { scopeWalksAgentFiles } from './session-scope-cwd'

// ZCode's CLI stores its OpenCode-shaped history in a separate database.
// Keep discovery separate so an OpenCode install cannot absorb ZCode rows.
export function zcodeDiscoveries(
  options: AiVaultScanOptions,
  limit: number,
  issues: AiVaultScanIssue[]
): Promise<SessionFileDiscovery>[] {
  const dbPath = options.zcodeDbPath ?? join(homedir(), '.zcode', 'cli', 'db', 'db.sqlite')
  const discover = async (): Promise<SessionFileDiscovery> => {
    if (!(await zcodeDatabaseExists(dbPath, issues, options.signal))) {
      return { agent: 'zcode' as const, rootDir: dbPath, files: [] }
    }
    const list = (scopePaths?: readonly string[]) =>
      listZcodeSqliteSessionsViaWorker({
        dbPaths: [dbPath],
        limit,
        issues,
        scopePaths,
        signal: options.signal
      }).then((candidates) => candidates.map((candidate) => candidate.file))
    const [files, scopeFiles] = await Promise.all([
      list(),
      scopeWalksAgentFiles('zcode', options.scopePaths) ? list(options.scopePaths) : undefined
    ])
    return {
      agent: 'zcode' as const,
      rootDir: dbPath,
      files,
      ...(scopeFiles ? { scopeFiles } : {})
    }
  }
  return [discover()]
}

async function zcodeDatabaseExists(
  dbPath: string,
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): Promise<boolean> {
  try {
    await access(dbPath)
    return true
  } catch (error) {
    throwIfSignalAborted(signal)
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    issues.push({
      agent: 'zcode',
      path: dbPath,
      message: error instanceof Error ? error.message : String(error)
    })
    return false
  }
}
