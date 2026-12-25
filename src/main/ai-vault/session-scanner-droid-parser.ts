import { openTranscriptReadStream } from '../native-chat/transcript-fs-access'
import { createInterface } from 'node:readline'
import type { AiVaultSession } from '../../shared/ai-vault-types'
import type { ExecutionHostId } from '../../shared/execution-host'
import type {
  FileWithMtime,
  ResumableSessionParseState,
  SessionAccumulator
} from './session-scanner-types'
import type { TranscriptMessageSink } from './session-transcript-consumers'
import {
  accumulatorFoldResumeState,
  addPreviewContent,
  addPreviewMessage,
  createAccumulator,
  sessionIdFromFileName,
  updateTimeline
} from './session-scanner-accumulator'
import {
  asRecord,
  extractMessageText,
  extractString,
  normalizeTitleText,
  parseJsonObject
} from './session-scanner-values'

type ParserSessionOptions = {
  executionHostId?: ExecutionHostId
  executionHostPlatform?: NodeJS.Platform | null
}

export async function parseDroidSessionFile(
  file: FileWithMtime,
  platform: NodeJS.Platform = process.platform,
  messages?: TranscriptMessageSink
): Promise<AiVaultSession | null> {
  const input = openTranscriptReadStream(file.path, { encoding: 'utf-8' })
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    return await parseDroidSessionLines({ file, lines, platform, messages })
  } finally {
    // readline.close() leaves the underlying stream open; destroy it so a
    // mid-parse throw cannot leak the transcript handle.
    lines.close()
    input.destroy()
  }
}

function consumeDroidRecordLine(accumulator: SessionAccumulator, line: string): void {
  const record = parseJsonObject(line)
  if (!record) {
    return
  }
  updateTimeline(accumulator, record.timestamp)
  if (record.type === 'session_start') {
    accumulator.sessionId = extractString(record.id) ?? accumulator.sessionId
    accumulator.title = normalizeTitleText(extractString(record.title) ?? '')
    accumulator.cwd = extractString(record.cwd) ?? accumulator.cwd
    return
  }
  const streamSessionId = extractString(record.session_id) ?? extractString(record.sessionId)
  if (streamSessionId) {
    accumulator.sessionId = streamSessionId
  }
  // Model and token usage come from the settings sidecar (session-scanner-droid-settings.ts).
  if (record.type === 'message') {
    consumeDroidMessage(accumulator, record)
  }
}

export function createDroidSessionResumeState(
  file: FileWithMtime,
  messages?: TranscriptMessageSink
): ResumableSessionParseState {
  return accumulatorFoldResumeState(
    createAccumulator({
      agent: 'droid',
      file,
      sessionId: sessionIdFromFileName(file.path),
      messages
    }),
    consumeDroidRecordLine
  )
}

async function parseDroidSessionLines(args: {
  file: FileWithMtime
  lines: AsyncIterable<string> | Iterable<string>
  platform: NodeJS.Platform
  options?: ParserSessionOptions
  messages?: TranscriptMessageSink
}): Promise<AiVaultSession | null> {
  const state = createDroidSessionResumeState(args.file, args.messages)
  for await (const line of args.lines) {
    state.consumeLine(line)
  }
  return state.finalize(args.platform, args.options)
}

function consumeDroidMessage(
  accumulator: SessionAccumulator,
  record: Record<string, unknown>
): void {
  const role = extractString(record.role) ?? extractString(asRecord(record.message)?.role)
  if (role !== 'user' && role !== 'assistant') {
    return
  }
  accumulator.messageCount++
  if (role === 'user') {
    accumulator.title ??=
      normalizeTitleText(extractString(record.text) ?? '') ||
      extractMessageText(asRecord(record.message))
  }
  const text = extractString(record.text)
  if (text) {
    addPreviewMessage(accumulator, { role, text, timestamp: record.timestamp })
  } else {
    const content = asRecord(record.message)?.content
    addPreviewContent(
      accumulator,
      role,
      role === 'user' ? withoutDroidReminderBlocks(content) : content,
      record.timestamp
    )
  }
}

// Droid stores its injected context as whole text blocks ahead of the typed prompt.
function withoutDroidReminderBlocks(content: unknown): unknown {
  if (!Array.isArray(content)) {
    return content
  }
  return content.filter(
    (block) => !extractString(asRecord(block)?.text)?.startsWith('<system-reminder>')
  )
}
