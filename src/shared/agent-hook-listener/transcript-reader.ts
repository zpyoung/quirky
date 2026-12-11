import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { readNodeFileWithinLimit } from '../node-bounded-file-reader'
import { parseAgentHookJson } from './request-body'
import { CopilotReplyLineReader } from './providers/copilot-transcript-reply'
import { extractAssistantTextFromLine } from './transcript-entry-text'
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

export async function readNewCopilotReply(
  transcriptPath: string,
  scan: { mtimeMs?: number; size?: number }
): Promise<string | undefined> {
  try {
    const stats = await stat(transcriptPath)
    if (!stats.isFile() || (scan.mtimeMs === stats.mtimeMs && scan.size === stats.size)) {
      return undefined
    }
    const length = Math.min(stats.size, TRANSCRIPT_MAX_SCAN_BYTES)
    const offset = stats.size - length
    const { buffer } = await readNodeFileWithinLimit(transcriptPath, length, {
      regularFileOnly: true,
      window: { offset, length }
    })
    scan.mtimeMs = stats.mtimeMs
    scan.size = stats.size
    const firstNewline = offset === 0 ? -1 : buffer.indexOf(10)
    if (offset !== 0 && firstNewline === -1) {
      return undefined
    }
    return (
      findLastExtractedTranscriptLineText(
        buffer.toString('utf8', firstNewline + 1),
        new CopilotReplyLineReader().extract
      ) || undefined
    )
  } catch {
    return undefined
  }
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
