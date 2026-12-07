import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import {
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session-account-home'
import {
  agentSessionProviderHandleChainHead,
  type AgentSessionProviderHandle
} from '../../shared/agent-session-provider-handle'
import type { AgentSessionRewindFork } from '../../shared/agent-session-rewind'
import { getClaudeProfileRouter } from '../claude-accounts/claude-profile-installed-router'
import type { StructuredAgentSessionAdapter } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { resolveSessionFilePath } from '../native-chat/session-file-resolver'
import { splitTranscriptStreamLines } from '../native-chat/transcript-stream-lines'
import { claudeSessionIdForRewind } from './claude-structured-session-id'
import { materializeClaudeRewindTranscript } from './claude-rewind-transcript'

type TranscriptPromptRow = { type: 'user'; uuid: string; parentUuid?: unknown }

function isPromptRow(value: unknown, promptUuid: string): value is TranscriptPromptRow {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'user' &&
    'uuid' in value &&
    value.uuid === promptUuid
  )
}

/**
 * Where a rewind to this prompt cuts: the prompt's parent, the last entry of the turn kept before
 * it, which is where Claude's truncating resume must fork. Null when the prompt opened the
 * conversation; undefined when the transcript holds no such prompt.
 */
export async function readClaudePromptParentUuid(input: {
  providerSessionId: string
  promptUuid: string
  claudeConfigDir: string
}): Promise<string | null | undefined> {
  const path = await resolveSessionFilePath('claude', input.providerSessionId, {
    claudeProjectsDir: join(input.claudeConfigDir, 'projects')
  })
  if (!path) {
    return undefined
  }
  for await (const { line } of splitTranscriptStreamLines(createReadStream(path))) {
    if (!line.includes(input.promptUuid)) {
      continue
    }
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (isPromptRow(row, input.promptUuid)) {
      return typeof row.parentUuid === 'string' && row.parentUuid ? row.parentUuid : null
    }
  }
  return undefined
}

/**
 * The fork that rewinds a chat to before `prompt`: a new session holding the conversation up to the
 * prompt's parent, read from the prompt's own session so a rewind past an earlier rewind still finds
 * it. Null when no searched home holds that prompt.
 */
export async function resolveClaudeRewindFork(input: {
  quirkySessionId: string
  rewindOperationId: string
  head: AgentSessionProviderHandle
  prompt: { sessionId: string; uuid: string }
  claudeConfigDirs: readonly string[]
}): Promise<AgentSessionRewindFork | null> {
  for (const claudeConfigDir of new Set(input.claudeConfigDirs)) {
    const parent = await readClaudePromptParentUuid({
      providerSessionId: input.prompt.sessionId,
      promptUuid: input.prompt.uuid,
      claudeConfigDir
    })
    if (parent !== undefined) {
      const fork = {
        sessionId: claudeSessionIdForRewind(input.quirkySessionId, input.rewindOperationId),
        sourceSessionId: input.prompt.sessionId,
        ...(parent ? { throughEntryId: parent } : {}),
        replacesSessionId: input.head.nativeId
      }
      const sourcePath = await resolveSessionFilePath('claude', input.prompt.sessionId, {
        claudeProjectsDir: join(claudeConfigDir, 'projects'),
        strictErrors: true
      })
      if (!sourcePath) {
        return null
      }
      return materializeClaudeRewindTranscript(sourcePath, fork)
    }
  }
  return null
}

/** The adapter's answer: the fork for a rewind of `record` to before `beforeMessage`, read from any
 *  Claude home the chat's conversations may be in. */
export const claudeForkForRewind: NonNullable<
  StructuredAgentSessionAdapter['forkForRewind']
> = async ({ record, beforeMessage, rewindOperationId }) => {
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  if (!head) {
    return { ok: false, reason: 'invalid-target' }
  }
  const fork = await resolveClaudeRewindFork({
    quirkySessionId: record.sessionId,
    rewindOperationId,
    head,
    prompt: beforeMessage,
    claudeConfigDirs: claudeConfigDirsFor(record.accountHome)
  })
  return fork ? { ok: true, fork } : { ok: false, reason: 'invalid-target' }
}

/** The Claude homes a chat's conversations may be in: its own account's first, then every home
 *  Quirky knows, since the chat's account may have changed since the conversation was written. */
export function claudeConfigDirsFor(accountHome: AgentSessionAccountHome): string[] {
  const router = getClaudeProfileRouter()
  return [
    requireLegacyAgentSessionAccountHome(accountHome).path,
    ...(router ? [...router.accountHomes(), router.systemDefaultHome()] : [])
  ]
}
