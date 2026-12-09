import type { SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { createReadStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentSessionRewindFork } from '../../shared/agent-session-rewind'
import { durableWriteTempPath, renameDurable, writeTempFileDurable } from '../durable-file-write'
import { splitTranscriptStreamLines } from '../native-chat/transcript-stream-lines'
import { loadClaudeAgentSdk } from './claude-stream-json-connection'

function isTranscriptEntry(value: unknown): value is SessionStoreEntry {
  return (
    typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string'
  )
}

function parseTranscriptEntry(line: string): SessionStoreEntry | undefined {
  try {
    const entry: unknown = JSON.parse(line)
    return isTranscriptEntry(entry) ? entry : undefined
  } catch {
    return undefined
  }
}

/**
 * Forks Claude conversation `sourceSessionId`, read from `sourcePath`, into a new session written
 * beside it, through Claude's own fork for branch selection, compaction and UUID remapping. Keeps
 * the whole conversation, or through `upToMessageId` when given; the source is never written.
 */
export async function forkClaudeTranscript(input: {
  sourcePath: string
  sourceSessionId: string
  upToMessageId?: string
}): Promise<{ sessionId: string; filePath: string; resumeCursor: string } | null> {
  const { sourcePath } = input
  const { forkSession } = await loadClaudeAgentSdk()
  let written: { filePath: string; resumeCursor: string } | undefined
  let metadataOnly = false
  const result = await forkSession(input.sourceSessionId, {
    ...(input.upToMessageId ? { upToMessageId: input.upToMessageId } : {}),
    // A store pins both reads and writes to the resolved account, without changing process.env.
    sessionStore: {
      load: async () => {
        const entries: SessionStoreEntry[] = []
        for await (const { line } of splitTranscriptStreamLines(createReadStream(sourcePath))) {
          if (!line.trim()) {
            continue
          }
          const entry = parseTranscriptEntry(line)
          // Skip torn lines (crash mid-write) like the SDK's own local reader does.
          if (entry) {
            entries.push(entry)
          }
        }
        return entries
      },
      append: async (key, entries) => {
        const resumeCursor = entries.findLast(
          (entry) => entry.type === 'assistant' || entry.type === 'user'
        )?.uuid
        if (!resumeCursor) {
          metadataOnly = true
          return
        }
        const destination = join(dirname(sourcePath), `${key.sessionId}.jsonl`)
        const temporary = durableWriteTempPath(destination)
        try {
          await writeTempFileDurable(
            temporary,
            `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
            0o600
          )
          await renameDurable(temporary, destination)
        } finally {
          await rm(temporary, { force: true })
        }
        written = { filePath: destination, resumeCursor }
      }
    }
  })
  if (!written) {
    if (metadataOnly) {
      return null
    }
    throw new Error('claude fork wrote no transcript')
  }
  return { sessionId: result.sessionId, ...written }
}

/** The rewind's fork, materialized through `forkClaudeTranscript` when it cuts the conversation. */
export async function materializeClaudeRewindTranscript(
  sourcePath: string,
  fork: AgentSessionRewindFork
): Promise<AgentSessionRewindFork> {
  if (!fork.throughEntryId) {
    return { ...fork, materialized: true }
  }
  const forked = await forkClaudeTranscript({
    sourcePath,
    sourceSessionId: fork.sourceSessionId,
    upToMessageId: fork.throughEntryId
  })
  if (!forked) {
    // metadata alone (hooks, system notes) launches fresh, as a rewind to the first message does
    return {
      sessionId: fork.sessionId,
      sourceSessionId: fork.sourceSessionId,
      replacesSessionId: fork.replacesSessionId,
      materialized: true
    }
  }
  return {
    ...fork,
    sessionId: forked.sessionId,
    resumeCursor: forked.resumeCursor,
    materialized: true
  }
}
