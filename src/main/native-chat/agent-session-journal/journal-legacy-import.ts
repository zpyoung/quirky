// Hydrating a journal from a bridge-era transcript.
//
// Ordinary messages reuse the existing per-agent transcript decoders; Pi also
// projects its saved branch and summaries. The decoders return a render model
// with no identity, so the import wraps them: the wrapper
// reads an identity anchor off the SAME raw line, then delegates the content.
//
// Import always opens a fresh epoch. The imported timeline is a best-effort
// reconstruction with import-scoped identities for most providers, so it must
// never be spliced into a sequence space that a structured session is also
// writing; a later structured resume rolls the epoch again and rebuilds.

import {
  adoptedTranscriptSourceObserver,
  assertAdoptedSourceIdentity,
  validateAdoptedOpenCodeSource,
  type AdoptedTranscriptSource
} from './adopted-transcript-source'
import { createReadStream } from 'node:fs'
import type { AgentType } from '../../../shared/agent-status-types'
import type {
  AgentJournalCursor,
  AgentJournalItemBody,
  AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import type { NativeChatBlock, NativeChatMessage } from '../../../shared/native-chat-types'
import { resolveNativeChatTranscriptAgent } from '../../../shared/native-chat-agent-support'
import { resolveSessionFilePath, type ResolveSessionFileOptions } from '../session-file-resolver'
import {
  decodeClaudeTranscriptLine,
  decodeCodexTranscriptLine,
  decodeGrokTranscriptLine,
  decodeOmpTranscriptLine
} from '../transcript-line-decoders'
import { decodeCopilotTranscriptLine } from '../../copilot/copilot-transcript-decoder'
import { decodeKimiWireLine } from '../../kimi/kimi-transcript-decoder'
import { createKimiActiveBranch } from '../../kimi/kimi-wire-active-branch'
import { decodeTranscriptStream } from '../transcript-stream-lines'
import { readOpenCodeNativeChatTranscriptFull } from '../transcript-opencode'
import { readHermesChatTranscriptViaWorker } from '../../ai-vault/session-scanner-opencode-sqlite-worker-spawn'
import { boundSubagentEntryId } from '../subagent-entry-id-bounds'
import { codexInheritedRolloutSegments } from '../../codex/codex-rollout-history-base'
import { createLegacyIdentityTracker } from './journal-legacy-identity'
import { createPiTranscriptCollector } from './journal-pi-active-branch'
import { createNewestItemWindow } from './journal-newest-item-window'
import type { JournalReplacementItem } from './journal-epoch-replacement'
import {
  boundInlineText,
  boundToolInput,
  type JournalPayloadLimits
} from './journal-payload-bounds'
import type { AgentSessionJournal } from './journal-store'

/** Import preserves the bounded history window; the transcript remains the complete source. */
export const LEGACY_IMPORT_BLOCK_LIMITS: JournalPayloadLimits = { inlineHeadBytes: 16 * 1024 }

export type LegacyImportOptions = ResolveSessionFileOptions & {
  /** Resolve directly to this file, skipping path discovery. */
  filePath?: string
  source?: AdoptedTranscriptSource
  limits?: JournalPayloadLimits
  decodedMessageIdentities?: true
  signal?: AbortSignal
}

/** One transcript line; the resume reconciler reads the same file under the same bound. */
const MAX_LEGACY_IMPORT_RECORD_BYTES = 16 * 1024 * 1024
/** Bounded history kept from a source of any size. The agent resumes the whole conversation
 *  itself, so only the chat's earliest messages fall outside this. */
const MAX_LEGACY_IMPORT_RETAINED_BYTES = 16 * 1024 * 1024
/** A roster is a status list; an imported one is as untrusted as any other block. */
const MAX_LEGACY_IMPORT_SUBAGENTS = 64

export type LegacyImportResult =
  | {
      ok: true
      epoch: string
      cursor: AgentJournalCursor
      imported: number
      /** False when the transcript held no messages and the epoch was left as it stood. */
      replaced: boolean
    }
  | { ok: false; error: string }

type PreparedLegacyImport =
  | { ok: true; items: JournalReplacementItem[]; sourceEmpty: boolean; launchDirectory?: string }
  | { ok: false; error: string }

export async function importLegacyTranscriptIntoJournal(input: {
  journal: AgentSessionJournal
  agent: AgentType
  sessionId: string
  fence: number
  options?: LegacyImportOptions
}): Promise<LegacyImportResult> {
  const prepared = await prepareLegacyTranscriptImport(input)
  if (!prepared.ok) {
    return prepared
  }
  // An empty import leaves the epoch as it stands.
  if (prepared.items.length === 0) {
    const current = input.journal.cursor()
    return { ok: true, epoch: current.epoch, cursor: current, imported: 0, replaced: false }
  }
  const cursor = await input.journal.replaceEpochItems('legacy_import', input.fence, prepared.items)
  return { ok: true, epoch: cursor.epoch, cursor, imported: prepared.items.length, replaced: true }
}

export async function prepareLegacyTranscriptImport(input: {
  agent: AgentType
  sessionId: string
  options?: LegacyImportOptions
}): Promise<PreparedLegacyImport> {
  const options = input.options ?? {}
  const limits = options.limits ?? LEGACY_IMPORT_BLOCK_LIMITS
  if (input.agent === 'hermes' && options.filePath?.endsWith('/state.db')) {
    try {
      const read = await readHermesChatTranscriptViaWorker(
        { dbPath: options.filePath, sessionId: input.sessionId },
        options.signal
      )
      const launchDirectory = options.source
        ? await assertAdoptedSourceIdentity(
            options.source,
            { sessionId: read ? input.sessionId : null, cwd: read?.cwd ?? null },
            true,
            options.signal,
            'hermes'
          )
        : undefined
      const retained = createNewestItemWindow(MAX_LEGACY_IMPORT_RETAINED_BYTES)
      for (const message of read?.messages ?? []) {
        retained.push(
          replacementItem(
            message,
            {
              provider: 'legacy',
              agent: 'hermes',
              sessionId: input.sessionId,
              recordId: message.id
            },
            limits
          )
        )
      }
      return {
        ok: true,
        items: retained.items(),
        sourceEmpty: !read?.messages.length,
        launchDirectory
      }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  // OMP is a Pi fork that kept Pi's session format, so OMP's decoder reads Pi's sessions too.
  const transcriptAgent =
    input.agent === 'pi'
      ? 'omp'
      : input.agent === 'kimi'
        ? 'kimi'
        : input.agent === 'copilot'
          ? 'copilot'
          : resolveNativeChatTranscriptAgent(input.agent)
  if (!transcriptAgent) {
    return { ok: false, error: `Unsupported agent for journal import: ${input.agent}` }
  }
  if (transcriptAgent === 'opencode') {
    return prepareOpenCodeImport({ ...input, limits })
  }
  const filePath =
    options.filePath ?? (await resolveSessionFilePath(input.agent, input.sessionId, options))
  if (!filePath) {
    return { ok: false, error: `No transcript found for ${input.agent} session ${input.sessionId}` }
  }

  try {
    const { items, consumedBytes, launchDirectory } = await decodeReplacementItems({
      filePath,
      transcriptAgent,
      agent: input.agent,
      sessionId: input.sessionId,
      source: options.source,
      signal: options.signal,
      decodedMessageIdentities: options.decodedMessageIdentities,
      limits
    })
    return { ok: true, items, sourceEmpty: consumedBytes === 0, launchDirectory }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** OpenCode keeps conversations in a database (`filePath` names it), read by the reader its
 *  transcript view uses; its message ids are stable, so they are the identities. */
async function prepareOpenCodeImport(input: {
  agent: AgentType
  sessionId: string
  options?: LegacyImportOptions
  limits: JournalPayloadLimits
}): Promise<PreparedLegacyImport> {
  const dbPath = input.options?.filePath
  let launchDirectory: string | undefined
  if (input.options?.source) {
    if (!dbPath) {
      return { ok: false, error: 'The conversation database is unavailable.' }
    }
    try {
      launchDirectory = await validateAdoptedOpenCodeSource(
        dbPath,
        input.options.source,
        input.options.signal
      )
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }
  const read = await readOpenCodeNativeChatTranscriptFull(
    input.sessionId,
    dbPath ? { resolveDbPath: async () => dbPath } : {}
  )
  if ('error' in read) {
    return { ok: false, error: read.error }
  }
  const identities = read.messages.map((message): AgentJournalItemIdentity => ({
    provider: 'legacy',
    agent: input.agent,
    sessionId: input.sessionId,
    recordId: message.id
  }))
  const items = replacementItems(read.messages, identities, input.limits)
  return { ok: true, items, sourceEmpty: read.sourceEmpty === true, launchDirectory }
}

function replacementItems(
  messages: readonly NativeChatMessage[],
  identities: readonly AgentJournalItemIdentity[],
  limits: JournalPayloadLimits
): JournalReplacementItem[] {
  const replacement: JournalReplacementItem[] = []
  for (const [index, message] of messages.entries()) {
    const identity = identities[index]
    if (identity) {
      replacement.push(replacementItem(message, identity, limits))
    }
  }
  return replacement
}

function replacementItem(
  message: NativeChatMessage,
  identity: AgentJournalItemIdentity,
  limits: JournalPayloadLimits
): JournalReplacementItem {
  return {
    identity,
    body: legacyItemBody(message, limits),
    observedAt: message.timestamp ?? undefined,
    // Imported history is no generation's work: never current, whatever it says still runs.
    ownerFence: 0
  }
}

const TRANSCRIPT_DECODERS = {
  claude: decodeClaudeTranscriptLine,
  codex: decodeCodexTranscriptLine,
  grok: decodeGrokTranscriptLine,
  omp: decodeOmpTranscriptLine,
  kimi: (line: string) => decodeKimiWireLine(line)?.message ?? null,
  copilot: decodeCopilotTranscriptLine
} as const

/** Run the real decoder while recording an identity anchor per emitted message. Each message is
 *  bounded as it is read and only the newest fit the retained budget, so memory tracks what is
 *  kept, never the source's size. */
async function decodeReplacementItems(input: {
  filePath: string
  transcriptAgent: keyof typeof TRANSCRIPT_DECODERS
  agent: AgentType
  sessionId: string
  decodedMessageIdentities?: true
  source?: AdoptedTranscriptSource
  signal?: AbortSignal
  limits: JournalPayloadLimits
}): Promise<{ items: JournalReplacementItem[]; consumedBytes: number; launchDirectory?: string }> {
  const source = input.source
    ? adoptedTranscriptSourceObserver({
        agent: input.agent,
        filePath: input.filePath,
        source: input.source,
        signal: input.signal,
        maxSourceBytes: MAX_LEGACY_IMPORT_RECORD_BYTES
      })
    : null
  const tracker = createLegacyIdentityTracker({
    transcriptAgent: input.transcriptAgent,
    agent: input.agent,
    sessionId: input.sessionId
  })
  const decode = TRANSCRIPT_DECODERS[input.transcriptAgent]
  const toItem = (message: NativeChatMessage, identity: AgentJournalItemIdentity) =>
    replacementItem(message, identity, input.limits)
  const retained = createNewestItemWindow(MAX_LEGACY_IMPORT_RETAINED_BYTES)
  const pi =
    input.agent === 'pi'
      ? createPiTranscriptCollector(toItem, (line, lineIndex) => tracker.identify(line, lineIndex))
      : null
  const kimiBranch =
    input.transcriptAgent === 'kimi' ? await readKimiActiveBranch(input.filePath) : null
  let lineIndex = 0
  const decodeRecord =
    (observed: boolean) =>
    (line: string, fallbackId: string): null => {
      if (observed && !kimiBranch) {
        source?.observe(line)
      }
      const currentLineIndex = lineIndex
      lineIndex += 1
      if (kimiBranch && !kimiBranch(lineIndex)) {
        return null
      }
      if (pi) {
        pi.record(line, fallbackId, currentLineIndex)
        return null
      }
      const message = decode(line, fallbackId)
      if (message) {
        retained.push(
          toItem(
            message,
            input.decodedMessageIdentities || input.transcriptAgent === 'kimi'
              ? {
                  provider: 'legacy',
                  agent: input.agent,
                  sessionId: input.sessionId,
                  recordId: message.id
                }
              : tracker.identify(line, currentLineIndex)
          )
        )
      }
      return null
    }
  try {
    // A Codex fork's rollout holds only its own records; the parent history it was forked from is
    // read first, and is not the adopted source the observer checks.
    const inherited =
      input.transcriptAgent === 'codex' ? await codexInheritedRolloutSegments(input.filePath) : []
    for (const segment of inherited) {
      if (segment.endByteOffset > 0) {
        await decodeTranscriptStream(
          createReadStream(segment.filePath, { end: segment.endByteOffset - 1 }),
          segment.filePath,
          0,
          decodeRecord(false),
          true,
          MAX_LEGACY_IMPORT_RECORD_BYTES
        )
      }
    }
    const { consumedBytes } = await decodeTranscriptStream(
      createReadStream(input.filePath),
      input.filePath,
      0,
      decodeRecord(true),
      true,
      MAX_LEGACY_IMPORT_RECORD_BYTES
    )
    const launchDirectory = consumedBytes > 0 ? await source?.validate() : undefined
    if (pi) {
      await pi.project(retained.push)
    }
    return { items: retained.items(), consumedBytes, launchDirectory }
  } finally {
    pi?.close()
  }
}

async function readKimiActiveBranch(filePath: string): Promise<(line: number) => boolean> {
  const branch = createKimiActiveBranch()
  await decodeTranscriptStream(
    createReadStream(filePath),
    filePath,
    0,
    (line) => {
      branch.number(line)
      return null
    },
    true,
    MAX_LEGACY_IMPORT_RECORD_BYTES
  )
  return branch.onActiveChain()
}

/**
 * A message whose only content is a tool invocation becomes a tool-call item so
 * the reducer renders it as one. Everything else stays a message item with its
 * blocks bounded in place.
 */
function legacyItemBody(
  message: NativeChatMessage,
  limits: JournalPayloadLimits
): AgentJournalItemBody {
  const only = message.blocks.length === 1 ? message.blocks[0] : undefined
  if (only?.type === 'tool-call') {
    // Legacy transcripts are untrusted and can contain arbitrarily large tool
    // arguments. Keep them on the same bounded path as live events before the
    // replacement epoch is published.
    return {
      kind: 'tool-call',
      name: only.name,
      input: boundToolInput(only.input, limits),
      ...(only.callId !== undefined ? { callId: only.callId } : {}),
      state: 'completed'
    }
  }
  return {
    kind: 'message',
    role: message.role,
    blocks: message.blocks.map((block) => boundBlock(block, limits))
  }
}

/** Every block that can carry untrusted bulk is bounded here, tool calls
 *  included: a provider decoder is free to put one alongside narration, and the
 *  sole-block path above never sees those. The remainder is discarded rather
 *  than stored elsewhere — the marker keeps its digest and byte length, and the
 *  source transcript remains the full copy. */
function boundBlock(block: NativeChatBlock, limits: JournalPayloadLimits): NativeChatBlock {
  if (block.type === 'text') {
    return { ...block, text: boundInlineText(block.text, limits).text }
  }
  if (block.type === 'tool-result') {
    return { ...block, output: boundInlineText(block.output, limits).text }
  }
  if (block.type === 'tool-call') {
    return { ...block, input: boundToolInput(block.input, limits) }
  }
  if (block.type === 'subagent-group') {
    return {
      ...block,
      agents: block.agents.slice(0, MAX_LEGACY_IMPORT_SUBAGENTS).map((agent) => ({
        ...agent,
        // The id is the roster key, so it is bounded with a digest rather than
        // clipped to a prefix that two distinct children could share.
        id: boundSubagentEntryId(agent.id),
        label: boundInlineText(agent.label, limits).text
      }))
    }
  }
  return block
}
