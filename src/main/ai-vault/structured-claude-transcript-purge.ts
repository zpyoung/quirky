import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { claudeConfigDirsFor } from '../claude/claude-rewind-fork'
import { claudeSessionIdForQuirkySession } from '../claude/claude-structured-session-id'
import { isENOENT } from '../ipc/filesystem-path-containment'
import type { AgentSessionRecordStore } from '../runtime/agent-session-record-store'
import { purgeHostClaudeTranscript } from './host-session-delete'
import { claudeProjectsRootDirs } from './session-scanner-roots'
import { purgeClaudeSearchInService } from './session-scanner-service-spawn'

function claudeConversationIds(record: AgentSessionRecord, ids: Set<string>): void {
  for (const segment of [record, ...(record.dormantSegments ?? [])]) {
    for (const { handle } of segment.providerHandleChain) {
      if (handle.agent === 'claude') {
        ids.add(handle.nativeId)
      }
    }
    if (segment.provider === 'claude' && segment.providerContextBoundary) {
      ids.add(
        claudeSessionIdForQuirkySession(
          record.sessionId,
          segment.providerContextBoundary.operationId
        )
      )
    }
  }
  if (
    record.provider === 'claude' &&
    record.rewind?.providerFork &&
    record.rewind.phase !== 'refused'
  ) {
    ids.add(record.rewind.providerFork.sessionId)
  }
}

async function readDirectory(path: string) {
  try {
    return await readdir(path, { withFileTypes: true })
  } catch (error) {
    if (isENOENT(error)) {
      return []
    }
    throw error
  }
}

/** Channel bots run Claude. Look up every exact provider id, not a truncated Session History list. */
export async function purgeStructuredClaudeTranscripts(
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'listRecords'>,
  sessionId: string
): Promise<void> {
  const record = store.getRecord(sessionId)
  const projectsDirs = new Set(claudeProjectsRootDirs({}))
  // This provider id can have a file before the first provider handle is proved.
  const ids = new Set([claudeSessionIdForQuirkySession(sessionId)])
  if (record) {
    for (const segment of [record, ...(record.dormantSegments ?? [])]) {
      if (segment.provider !== 'claude') {
        throw new Error('Cannot purge a bot channel transcript from an unsupported provider.')
      }
      for (const home of claudeConfigDirsFor(segment.accountHome)) {
        projectsDirs.add(join(home, 'projects'))
      }
    }
    claudeConversationIds(record, ids)
  }
  for (const other of store.listRecords()) {
    if (other.sessionId === sessionId) {
      continue
    }
    const owned = new Set<string>()
    claudeConversationIds(other, owned)
    if ([...owned].some((id) => ids.has(id))) {
      throw new Error('Cannot purge a provider transcript that another chat owns.')
    }
  }
  const removed: string[] = []
  for (const projectsDir of projectsDirs) {
    for (const project of await readDirectory(projectsDir)) {
      if (!project.isDirectory()) {
        continue
      }
      // Claude stores <project>/<uuid>.jsonl and the same-named subagent directory.
      const projectDir = join(projectsDir, project.name)
      const matching = new Set<string>()
      for (const { name } of await readDirectory(projectDir)) {
        const id = name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : name
        if (ids.has(id)) {
          matching.add(id)
        }
      }
      for (const id of matching) {
        const filePath = join(projectDir, `${id}.jsonl`)
        const result = await purgeHostClaudeTranscript(filePath, projectsDir)
        if (result.outcome !== 'deleted') {
          throw new Error(
            `Could not purge Claude transcript: ${result.outcome === 'rejected' ? result.reason : result.error}`
          )
        }
        removed.push(filePath)
      }
    }
  }
  await purgeClaudeSearchInService([...ids], removed)
}
