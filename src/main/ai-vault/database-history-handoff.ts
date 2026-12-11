import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { AiVaultSession } from '../../shared/ai-vault-types'
import { splitHermesStateDbPath } from '../../shared/hermes-state-db-path'
import { splitOpenCodeSqliteCandidate } from '../../shared/opencode-sqlite-session-path'
import {
  captureHermesSqliteSessionViaWorker,
  captureOpenCode2SqliteSessionViaWorker,
  captureOpenCodeSqliteSessionViaWorker,
  captureZcodeSqliteSessionViaWorker
} from './session-scanner-opencode-sqlite-worker-spawn'

type DatabaseHistorySource = {
  dbPath: string
  sessionId: string
  agent: keyof typeof captureSession
}

const captureSession = {
  opencode: captureOpenCodeSqliteSessionViaWorker,
  opencode2: captureOpenCode2SqliteSessionViaWorker,
  zcode: captureZcodeSqliteSessionViaWorker,
  hermes: captureHermesSqliteSessionViaWorker
}
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
const SNAPSHOT_LIFETIME_MS = 24 * 60 * 60 * 1000

export function databaseHistorySource(session: AiVaultSession): DatabaseHistorySource | null {
  const { agent, filePath, sessionId } = session
  if (agent === 'hermes') {
    const candidate = splitHermesStateDbPath(filePath)
    return candidate?.sessionId === sessionId ? { ...candidate, agent } : null
  }
  if (agent !== 'opencode' && agent !== 'opencode2' && agent !== 'zcode') {
    return null
  }
  const candidate = splitOpenCodeSqliteCandidate(filePath, agent)
  if (candidate) {
    return candidate.sessionId === sessionId ? { ...candidate, agent } : null
  }
  // Discovery returns the real DB path for these rows, not the synthetic candidate key.
  const name = basename(filePath)
  const isDatabase =
    agent === 'zcode' ? name === 'db.sqlite' : /^opencode(?:-[A-Za-z0-9_.-]+)?\.db$/i.test(name)
  return isDatabase ? { dbPath: filePath, sessionId, agent } : null
}

/** Export only the selected session's bounded transcript; its provider database is never linked. */
export async function exportDatabaseHistoryTranscript(
  source: DatabaseHistorySource,
  signal?: AbortSignal
): Promise<string | null> {
  const capture = await captureSession[source.agent]({
    dbPath: source.dbPath,
    sessionId: source.sessionId,
    platform: process.platform,
    signal
  })
  signal?.throwIfAborted()
  if (capture.session?.sessionId !== source.sessionId || capture.messages.length === 0) {
    return null
  }
  const entries: string[] = []
  let byteLength = 0
  for (const { role, text } of capture.messages) {
    byteLength += role.length + 4 + Buffer.byteLength(text)
    if (byteLength > MAX_SNAPSHOT_BYTES) {
      return null
    }
    entries.push(`${role}:\n${text}\n\n`)
  }
  const directory = await mkdtemp(join(tmpdir(), 'quirky-history-handoff-'))
  const path = join(directory, 'transcript.txt')
  try {
    await writeFile(path, entries.join(''), { flag: 'wx', mode: 0o400, signal })
    signal?.throwIfAborted()
  } catch (error) {
    await rm(directory, { recursive: true, force: true })
    throw error
  }
  setTimeout(() => {
    void rm(directory, { recursive: true, force: true }).catch(() => undefined)
  }, SNAPSHOT_LIFETIME_MS).unref()
  return path
}
