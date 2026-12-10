import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/absolute-dir-override'
import type { AiVaultScanIssue } from '../../shared/ai-vault-types'
import { listHermesSqliteSessionsViaWorker } from '../ai-vault/session-scanner-opencode-sqlite-worker-spawn'
import type { AiVaultScanOptions, SessionFileDiscovery } from '../ai-vault/session-scanner-types'
import { admitTranscriptPath } from '../native-chat/transcript-path-admission'
import { hermesHistoryHomes, hermesProfileRoot, isHermesStateFile } from './hermes-chat-profile'

export async function discoverHermesHistory(
  options: AiVaultScanOptions,
  limit: number,
  issues: AiVaultScanIssue[]
): Promise<SessionFileDiscovery> {
  const home = options.hermesSessionsDir
    ? dirname(resolve(options.hermesSessionsDir))
    : resolveAbsoluteDirOverride(process.env.HERMES_HOME, join(homedir(), '.hermes'))
  const rootDir = hermesProfileRoot(home)
  const paths = await Promise.all(
    (await hermesHistoryHomes(rootDir)).map(async (profile) => {
      const dbPath = join(profile, 'state.db')
      try {
        const admitted = await admitTranscriptPath(profile, dbPath)
        return admitted?.relativePath === 'state.db' && (await isHermesStateFile(admitted.path))
          ? admitted.path
          : null
      } catch (error) {
        issues.push({
          agent: 'hermes',
          path: dbPath,
          kind: 'scope',
          message: error instanceof Error ? error.message : String(error)
        })
        return null
      }
    })
  )
  const dbPaths = paths.filter((path) => path !== null)
  const candidates = dbPaths.length
    ? await listHermesSqliteSessionsViaWorker({
        dbPaths,
        limit,
        issues,
        scopePaths: options.scopePaths,
        signal: options.signal
      })
    : []
  const newest = candidates.map(({ file }) => file)
  return {
    agent: 'hermes',
    rootDir,
    files: newest.slice(0, limit),
    ...(options.scopePaths?.length ? { scopeFiles: newest.slice(limit) } : {})
  }
}
