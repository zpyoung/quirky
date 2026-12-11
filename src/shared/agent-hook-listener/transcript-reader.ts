import { closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { readNodeFileWithinLimit } from '../node-bounded-file-reader'
import { isRecord } from '../agent-status-child-work-value-guards'
import { parseAgentHookJson } from './request-body'
import { CopilotReplyLineReader } from './providers/copilot-transcript-reply'
import { extractAssistantTextFromLine, parseTranscriptRecord } from './transcript-entry-text'
import { scanFileRegionsBackward } from './reverse-file-region-scan'

export const TRANSCRIPT_CHUNK_BYTES = 64 * 1024
export const TRANSCRIPT_MAX_SCAN_BYTES = 4 * 1024 * 1024
export const EMPTY_TRANSCRIPT_REGION = Buffer.alloc(0)

/** Read origin evidence from the first record only; later user records cannot establish root ownership. */
export function readFirstTranscriptRecord(transcriptPath: string): unknown {
  try {
    const fd = openSync(transcriptPath, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      if (!fstatSync(fd).isFile()) {
        return undefined
      }
      const chunks: Buffer[] = []
      let bytesRead = 0
      while (bytesRead < TRANSCRIPT_MAX_SCAN_BYTES) {
        const buffer = Buffer.alloc(
          Math.min(TRANSCRIPT_CHUNK_BYTES, TRANSCRIPT_MAX_SCAN_BYTES - bytesRead)
        )
        const count = readSync(fd, buffer, 0, buffer.length, bytesRead)
        if (count === 0) {
          return parseAgentHookJson(Buffer.concat(chunks).toString('utf8'))
        }
        bytesRead += count
        const chunk = buffer.subarray(0, count)
        const newline = chunk.indexOf(10)
        chunks.push(newline === -1 ? chunk : chunk.subarray(0, newline))
        if (newline !== -1) {
          return parseAgentHookJson(Buffer.concat(chunks).toString('utf8'))
        }
      }
    } finally {
      closeSync(fd)
    }
  } catch {
    // Missing, partial or unreadable origin is re-observed on the next ordinary hook.
  }
  return undefined
}

export type CopilotStopTranscript = {
  path: string
  sessionId: string
  dev: number
  ino: number
  stopSize: number
  scannedSize: number
}

export function captureCopilotStopTranscript(
  path: string,
  sessionId: string
): CopilotStopTranscript | undefined {
  try {
    const stats = statSync(path)
    if (stats.isFile() && stats.size > 0) {
      const { dev, ino, size } = stats
      return { path, sessionId, dev, ino, stopSize: size, scannedSize: size }
    }
  } catch {
    // An unavailable transcript supplies no Stop-time evidence.
  }
}

/** Undefined means an append may still arrive; null means the Stop no longer owns the tail. */
export async function readNewCopilotReply(
  scan: CopilotStopTranscript,
  signal: AbortSignal
): Promise<string | null | undefined> {
  const matchesFile = (stats: { dev: number; ino: number }) =>
    stats.dev === scan.dev && stats.ino === scan.ino
  const stats = await stat(scan.path)
  signal.throwIfAborted()
  if (!stats.isFile() || !matchesFile(stats) || stats.size < scan.scannedSize) {
    return null
  }
  if (stats.size === scan.scannedSize) {
    return undefined
  }
  const length = Math.min(stats.size, TRANSCRIPT_MAX_SCAN_BYTES)
  const offset = stats.size - length
  const stop = scan.stopSize - offset
  if (stop <= 0) {
    return null
  }
  const tail = await readNodeFileWithinLimit(scan.path, length, {
    regularFileOnly: true,
    signal,
    window: { offset, length }
  })
  if (!matchesFile(tail.stats)) {
    return null
  }
  scan.scannedSize = stats.size
  if (tail.stats.size !== stats.size || tail.buffer[length - 1] !== 10) {
    return undefined
  }
  const start = offset === 0 ? 0 : tail.buffer.indexOf(10) + 1
  const append = tail.buffer.lastIndexOf(10, stop - 1) + 1
  if (append <= start) {
    return null
  }

  // A reply may finish a partial line at Stop, but a newly appended turn opening ends this search.
  const reader = new CopilotReplyLineReader()
  let reply: string | undefined
  const advanced = findLastExtractedTranscriptLineText(
    tail.buffer.toString('utf8', append),
    (line) => {
      const text = reader.extract(line)
      if (text === '') {
        return text
      }
      reply ??= text
      return undefined
    }
  )
  if (advanced !== undefined) {
    return null
  }
  if (!reply) {
    return undefined
  }
  const opening = findLastExtractedTranscriptLineText(
    tail.buffer.toString('utf8', start, append),
    (line) => (reader.extract(line) === '' ? '' : undefined)
  )
  if (opening === undefined) {
    return null
  }
  const origin = await readNodeFileWithinLimit(scan.path, TRANSCRIPT_CHUNK_BYTES, {
    regularFileOnly: true,
    signal,
    window: { offset: 0, length: Math.min(scan.stopSize, TRANSCRIPT_CHUNK_BYTES) }
  })
  if (!matchesFile(origin.stats)) {
    return null
  }
  if (origin.stats.size !== stats.size) {
    return undefined
  }
  const end = origin.buffer.indexOf(10)
  const record =
    end === -1 ? undefined : parseTranscriptRecord(origin.buffer.toString('utf8', 0, end))
  return record?.type === 'session.start' &&
    isRecord(record.data) &&
    record.data.sessionId === scan.sessionId
    ? reply
    : null
}

/** Copilot's events.jsonl has its own turn records; other transcripts read with the shared rules. */
export type AssistantTranscriptFormat = 'shared' | 'copilot'

export function readLastAssistantFromTranscriptOnce(
  transcriptPath: string,
  format: AssistantTranscriptFormat = 'shared'
): string | undefined {
  const extract =
    format === 'copilot' ? new CopilotReplyLineReader().extract : extractAssistantTextFromLine
  return readLastTextFromTranscriptOnce(transcriptPath, extract) || undefined
}

export function readLastTextFromTranscriptOnce(
  transcriptPath: string,
  extractLineText: (line: string) => string | undefined
): string | undefined {
  return scanFileRegionsBackward(
    transcriptPath,
    { chunkBytes: TRANSCRIPT_CHUNK_BYTES, maxScanBytes: TRANSCRIPT_MAX_SCAN_BYTES },
    (region) => findLastExtractedTranscriptLineText(region.toString('utf8'), extractLineText)
  )
}

export function findLastExtractedTranscriptLineText(
  text: string,
  extractLineText: (line: string) => string | undefined
): string | undefined {
  let lineEnd = text.length

  while (lineEnd > 0) {
    const index = text.lastIndexOf('\n', lineEnd - 1)

    const line = text.slice(index + 1, lineEnd).trim()
    if (line.length > 0) {
      const extracted = extractLineText(line)
      if (extracted !== undefined) {
        return extracted
      }
    }
    lineEnd = index
  }

  return undefined
}
