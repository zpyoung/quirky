import { openTranscriptReadStream } from '../native-chat/transcript-fs-access'
import { readStreamedSessionDocument } from './session-document-stream'
import { remoteSessionContentLines } from './remote-session-content-lines'
import { createInterface } from 'node:readline'
import type { AiVaultSession } from '../../shared/ai-vault-types'
import type {
  FileWithMtime,
  ResumableParseFinalizeOptions,
  ResumableSessionParseState,
  SessionAccumulator
} from './session-scanner-types'
import type { TranscriptMessageSink } from './session-transcript-consumers'
import {
  accumulatorSessionIdentity,
  addPreviewContent,
  cloneSessionAccumulator,
  createAccumulator,
  finalizeSession,
  SESSION_PREVIEW_MESSAGE_LIMIT,
  sessionIdFromFileName,
  updateTimeline
} from './session-scanner-accumulator'
import {
  patchGeminiMessageLog,
  rewindGeminiMessageLog,
  type GeminiMessageLog
} from './session-scanner-gemini-message-log'
import {
  arrayValue,
  asRecord,
  extractContentText,
  extractString,
  parseJsonObject,
  tokenTotal
} from './session-scanner-values'

export async function parseGeminiSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink,
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  if (file.path.endsWith('.jsonl')) {
    return parseGeminiJsonlSessionFile(file, platform, messages)
  }

  return parseGeminiSessionDocument(
    file,
    openTranscriptReadStream(file.path, {}),
    platform,
    {},
    signal,
    messages
  )
}

export async function parseGeminiSessionContent(
  file: FileWithMtime,
  content: string,
  platform: NodeJS.Platform = process.platform,
  options: ResumableParseFinalizeOptions = {},
  signal?: AbortSignal
): Promise<AiVaultSession | null> {
  if (file.path.endsWith('.jsonl')) {
    return parseGeminiJsonlSessionLines({
      file,
      lines: remoteSessionContentLines(content, signal),
      platform,
      options
    })
  }
  return parseGeminiJsonSessionContent(file, content, platform, options)
}

function parseGeminiJsonSessionContent(
  file: FileWithMtime,
  content: string,
  platform: NodeJS.Platform,
  options: ResumableParseFinalizeOptions = {},
  messages?: TranscriptMessageSink
): AiVaultSession | null {
  const record = asRecord(JSON.parse(content) as unknown)
  if (!record) {
    return null
  }
  const accumulator = createAccumulator({
    agent: 'gemini',
    file,
    sessionId: extractString(record.sessionId) ?? sessionIdFromFileName(file.path),
    messages
  })
  updateTimeline(accumulator, extractString(record.startTime))
  updateTimeline(accumulator, extractString(record.lastUpdated))
  for (const message of arrayValue(record.messages)) {
    consumeGeminiMessage(accumulator, asRecord(message))
  }
  return finalizeSession(accumulator, platform, options)
}

export async function parseGeminiJsonlSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const lines = createInterface({
    input: openTranscriptReadStream(file.path, { encoding: 'utf-8' }),
    crlfDelay: Infinity
  })
  return parseGeminiJsonlSessionLines({ file, lines, platform, messages })
}

type GeminiJsonlParseState = {
  // Its count, tokens and preview hold only the last record read; the log has the session's.
  accumulator: SessionAccumulator
  log: GeminiMessageLog
}

function consumeGeminiJsonlRecordLine(state: GeminiJsonlParseState, line: string): void {
  const record = parseJsonObject(line)
  if (!record) {
    return
  }
  const { accumulator } = state
  if (typeof record.$rewindTo === 'string') {
    rewindGeminiMessageLog(state.log, record.$rewindTo)
    return
  }
  const patch = asRecord(record.$patch)
  if (patch) {
    patchGeminiMessageLog(state.log, patch)
    return
  }
  const setRecord = asRecord(record.$set)
  if (setRecord) {
    updateTimeline(accumulator, extractString(setRecord.lastUpdated))
    if (Array.isArray(setRecord.messages)) {
      const replaced = state.log
      state.log = new Map()
      for (const value of setRecord.messages) {
        const message = asRecord(value)
        if (typeof message?.id === 'string') {
          logGeminiMessage(state, message, replaced.has(message.id))
        }
      }
    }
    return
  }
  const sessionId = extractString(record.sessionId)
  if (sessionId) {
    accumulator.sessionId = sessionId
  }
  updateTimeline(accumulator, extractString(record.startTime))
  updateTimeline(accumulator, extractString(record.lastUpdated))
  logGeminiMessage(state, record, typeof record.id === 'string' && state.log.has(record.id))
}

function logGeminiMessage(
  state: GeminiJsonlParseState,
  record: Record<string, unknown>,
  alreadyPublished: boolean
): void {
  const { accumulator, log } = state
  accumulator.messageCount = 0
  accumulator.totalTokens = 0
  accumulator.previewMessages = []
  consumeGeminiMessage(accumulator, record, { publishMessage: !alreadyPublished })
  const { messageCount, totalTokens, previewMessages } = accumulator
  log.set(typeof record.id === 'string' ? record.id : Symbol('message without id'), {
    messageCount,
    totalTokens,
    previewMessages
  })
}

// Resumable only for the JSONL log format; Gemini's legacy single-JSON
// session documents are rewritten in place and must be re-read whole.
export function createGeminiJsonlSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  return geminiJsonlResumeState({
    accumulator: createAccumulator({
      agent: 'gemini',
      file,
      sessionId: sessionIdFromFileName(file.path),
      messages
    }),
    log: new Map()
  })
}

function geminiJsonlResumeState(state: GeminiJsonlParseState): ResumableSessionParseState {
  return {
    consumeLine: (line) => consumeGeminiJsonlRecordLine(state, line),
    identity: () => accumulatorSessionIdentity(state.accumulator),
    clone: () =>
      geminiJsonlResumeState({
        accumulator: cloneSessionAccumulator(state.accumulator),
        log: new Map(state.log)
      }),
    touchFile: (file) => {
      state.accumulator.modifiedAt = file.modifiedAt
    },
    finalize: (platform, options) => {
      const tallies = [...state.log.values()]
      const previewMessages = tallies.flatMap((tally) => tally.previewMessages)
      return finalizeSession(
        {
          ...state.accumulator,
          messageCount: tallies.reduce((total, tally) => total + tally.messageCount, 0),
          totalTokens: tallies.reduce((total, tally) => total + tally.totalTokens, 0),
          previewMessages: previewMessages.slice(-SESSION_PREVIEW_MESSAGE_LIMIT),
          previewMessagesTruncated: previewMessages.length > SESSION_PREVIEW_MESSAGE_LIMIT
        },
        platform,
        options
      )
    }
  }
}

export async function parseGeminiJsonlSessionLines(args: {
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  options?: ResumableParseFinalizeOptions
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const state = createGeminiJsonlSessionResumeState(args.file, args.messages)
  for await (const line of args.lines) {
    state.consumeLine(line)
  }
  return state.finalize(args.platform, args.options)
}

/** Gemini records each tool response as a user message, for its own resume. */
function isToolResponse(content: unknown): boolean {
  const parts = arrayValue(content)
  return parts.length > 0 && parts.every((part) => asRecord(asRecord(part)?.functionResponse))
}

export function consumeGeminiMessage(
  accumulator: SessionAccumulator,
  record: Record<string, unknown> | null,
  options?: { publishMessage?: boolean }
): void {
  if (!record) {
    return
  }
  updateTimeline(accumulator, extractString(record.timestamp))
  if (record.type === 'user') {
    if (isToolResponse(record.content)) {
      return
    }
    accumulator.messageCount++
    accumulator.title ??= extractContentText(record.content)
    addPreviewContent(accumulator, 'user', record.content, record.timestamp, options)
    return
  }
  if (record.type === 'gemini') {
    accumulator.messageCount++
    addPreviewContent(accumulator, 'assistant', record.content, record.timestamp, options)
    const model = extractString(record.model)
    if (model) {
      accumulator.model = model
    }
    accumulator.totalTokens += tokenTotal(record.tokens)
  }
}

export async function parseGeminiSessionDocument(
  file: FileWithMtime,
  bytes: AsyncIterable<Buffer>,
  platform: NodeJS.Platform,
  options: ResumableParseFinalizeOptions,
  signal?: AbortSignal,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const parsed = await readStreamedSessionDocument({
    bytes,
    arrayKey: 'messages',
    fields: ['sessionId', 'startTime', 'lastUpdated'],
    create: () => {
      messages?.reset?.()
      return createAccumulator({
        agent: 'gemini',
        file,
        sessionId: sessionIdFromFileName(file.path),
        messages
      })
    },
    consume: (state, value) => consumeGeminiMessage(state, asRecord(value)),
    signal
  })
  if (!parsed) {
    return null
  }
  const { record, state: accumulator } = parsed
  accumulator.sessionId = extractString(record.sessionId) ?? sessionIdFromFileName(file.path)
  updateTimeline(accumulator, extractString(record.startTime))
  updateTimeline(accumulator, extractString(record.lastUpdated))
  return finalizeSession(accumulator, platform, options)
}
