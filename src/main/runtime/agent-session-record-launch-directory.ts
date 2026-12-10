import type { AgentSessionRecord } from '../../shared/agent-session-record'

/**
 * Pin the directory a session's provider was launched in.
 *
 * First writer wins: the pin records where the session ran, so no later launch may move it — a
 * move would be an explicit act, not a side effect of resolving a workspace again.
 */
export function pinAgentSessionRecordLaunchDirectory(
  record: AgentSessionRecord,
  launchDirectory: string,
  now: number
): AgentSessionRecord {
  if (record.launchDirectory !== undefined) {
    return record
  }
  return { ...record, launchDirectory, updatedAt: now }
}

/** Floating chats and adopted subfolder chats keep the directory they were founded in. */
export function agentSessionPinnedLaunchDirectory(record: AgentSessionRecord): string | undefined {
  return record.launchDirectory
}
