import { stat } from 'node:fs/promises'
import type { z } from 'zod'
import {
  buildAgentSessionTranscriptContext,
  composeAgentSessionContinuationPrompt
} from '../../shared/agent-session-continuation-prompt'
import { agentForksConversations, agentForksThroughChat } from '../../shared/agent-resume-argv'
import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult,
  AiVaultSessionResumePreparation
} from '../../shared/ai-vault-resume-preparation'
import { isAiVaultSessionResumableContent } from '../../shared/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { AiVaultSavedSessionRef } from '../../shared/rpc-contract/ai-vault-params'
import { listAiVaultSessions } from './cached-session-list'
import { copyStructuredChatConversation } from './structured-chat-conversation-copy'
import { assertLegacyAiVaultResumeAllowed } from './structured-session-ownership'
import { databaseHistorySource, exportDatabaseHistoryTranscript } from './database-history-handoff'

async function resolveSavedSession(
  source: z.infer<typeof AiVaultSavedSessionRef>,
  signal?: AbortSignal
) {
  const listing = await listAiVaultSessions(
    { limit: 500, force: true, ...(source.cwd ? { scopePaths: [source.cwd] } : {}) },
    { signal }
  )
  const session = listing.sessions.find(
    ({ id, executionHostId, agent, sessionId, filePath }) =>
      id === source.id &&
      executionHostId === LOCAL_EXECUTION_HOST_ID &&
      agent === source.agent &&
      sessionId === source.sessionId &&
      filePath === source.filePath
  )
  if (!session?.sessionId || !isAiVaultSessionResumableContent(session)) {
    throw new Error('This saved session is no longer available on this host. Refresh History.')
  }
  return session
}

export async function prepareSavedSessionHandoff(
  source: z.infer<typeof AiVaultSavedSessionRef>,
  signal?: AbortSignal
): Promise<{ focused: string; full?: string }> {
  const session = await resolveSavedSession(source, signal)
  const database = databaseHistorySource(session)
  let snapshot: string | null = null
  if (database) {
    try {
      snapshot = await exportDatabaseHistoryTranscript(database, signal)
    } catch {
      // A provider or oversized transcript that cannot be exported still has its focused preview.
      signal?.throwIfAborted()
    }
  }
  // A database row may have no exporter on this host. Never treat its store as a transcript file.
  const databasePath = /\.(?:db|sqlite3?)(?:-(?:shm|wal)|#.*)?$/i.test(session.filePath)
  const file = database || databasePath ? null : await stat(session.filePath).catch(() => null)
  const original = file?.isFile() && file.size > 0 ? session.filePath : null
  const path = snapshot ?? original
  const recent = path
    ? null
    : session.previewMessages
        .slice(-12)
        .map(({ role, text }) => `${role}: ${text.trim().slice(0, 1500)}`)
        .join('\n\n')
  if (!path && !recent) {
    throw new Error('This saved session has no transcript or recent messages to hand off.')
  }
  const status = {
    sourceAgent: session.agent,
    sourceTitle: session.title,
    sourceWorkingDirectory: session.cwd,
    lastPrompt: session.lastUserPrompt?.slice(0, 1500),
    lastAssistantMessage: session.previewMessages
      .findLast(({ role }) => role === 'assistant')
      ?.text.slice(0, 1500)
  }
  const focused = composeAgentSessionContinuationPrompt(
    status,
    buildAgentSessionTranscriptContext({
      mode: 'focused',
      transcriptPath: path,
      capturedTranscript: recent,
      exportedSnapshot: snapshot !== null,
      captureLabel: 'saved conversation preview'
    })
  )
  const full = path
    ? composeAgentSessionContinuationPrompt(
        status,
        buildAgentSessionTranscriptContext({
          mode: 'full',
          transcriptPath: path,
          capturedTranscript: null,
          exportedSnapshot: snapshot !== null,
          captureLabel: 'saved conversation preview'
        })
      )
    : undefined
  return { focused, ...(full ? { full } : {}) }
}

export async function prepareSavedSessionCliFork(
  source: z.infer<typeof AiVaultSavedSessionRef>,
  prepare: AiVaultSessionResumePreparation,
  signal?: AbortSignal
): Promise<AiVaultPrepareSessionResumeResult> {
  const session = await resolveSavedSession(source, signal)
  if (!agentForksConversations(session.agent)) {
    throw new Error('chat_fork_source_unavailable')
  }
  const args: AiVaultPrepareSessionResumeArgs = {
    agent: session.agent,
    sessionId: session.sessionId,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    filePath: session.filePath,
    codexHome: session.codexHome,
    fork: true
  }
  assertLegacyAiVaultResumeAllowed(args)
  const prepared = agentForksThroughChat(session.agent)
    ? // Do not allow the legacy filename heuristic to select a different provider session.
      await copyStructuredChatConversation({ ...args, filePath: '' })
    : await prepare(args)
  const copy = prepared?.forkedSession
  if (!prepared || (agentForksThroughChat(session.agent) && !copy)) {
    throw new Error('chat_fork_source_unavailable')
  }
  return {
    ...prepared,
    cliForkSource: {
      agent: copy?.agent ?? session.agent,
      sourceAgent: session.agent,
      sessionId: copy?.sessionId ?? session.sessionId,
      filePath: copy ? (copy.filePath ?? '') : session.filePath,
      cwd: session.cwd,
      codexHome:
        copy || prepared.useRealCodexHome
          ? null
          : (prepared.substituteCodexHome ?? session.codexHome),
      executionHostPlatform: process.platform
    }
  }
}
