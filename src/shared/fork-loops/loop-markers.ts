import type { ParsedMarker } from './loop-types'

const MARKER_LINE = /^LOOP_(DONE|BLOCKED|DECIDE)(?::\s*(.{1,500}))?$/
const ANSI_SEQUENCE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g')
const LEADING_NON_WORD = /^[^\p{L}\p{N}_]+/u

function normalizeLine(rawLine: string): string {
  return rawLine.replace(ANSI_SEQUENCE, '').replace(LEADING_NON_WORD, '').trimEnd()
}

function markerOf(line: string): ParsedMarker | null {
  const match = MARKER_LINE.exec(line)
  if (!match) {
    return null
  }
  const kind = match[1] === 'DONE' ? 'done' : match[1] === 'BLOCKED' ? 'blocked' : 'decide'
  return match[2] === undefined ? { kind } : { kind, text: match[2] }
}

function normalizedLines(text: string): string[] {
  return text.split('\n').map(normalizeLine)
}

/** What wrapping, borders and line marks leave of a line, so an echo compares with its prompt. */
const wordsOf = (line: string): string => line.replace(/[^\p{L}\p{N}_]+/gu, '')

/** Where `line` ends on a screen that wrapped it over several rows, or -1. */
function endOfWrapped(line: string, rows: readonly string[]): number {
  const words = wordsOf(line)
  for (let start = rows.length - 1; start >= 0; start -= 1) {
    let rest = words
    for (let row = start; rows[start] && rest.startsWith(rows[row] ?? '\n'); row += 1) {
      rest = rest.slice(rows[row]?.length)
      if (rest === '') {
        return row
      }
    }
  }
  return -1
}

/** Whether a row and the one before or after it follow each other in the prompt. */
function isWrappedEcho(row: number, rows: readonly string[], promptWords: string): boolean {
  const words = rows[row] ?? ''
  const before = rows.slice(0, row).findLast((other) => other !== '')
  const after = rows.slice(row + 1).find((other) => other !== '')
  return (
    (before !== undefined && promptWords.includes(before + words)) ||
    (after !== undefined && promptWords.includes(words + after))
  )
}

/**
 * The agent's own output, one cleaned line each, without the echo of the prompt that was sent.
 * Everything up to the echo's last line is dropped; when the echo cannot be located (scrolled off
 * or shortened), the lines that the prompt itself contains are dropped instead.
 */
export function agentOutputLines(output: string, sentPrompt: string | undefined): string[] {
  const lines = normalizedLines(output)
  const promptLines = normalizedLines(sentPrompt ?? '').filter((line) => line !== '')
  const lastPromptLine = promptLines.at(-1)
  if (!lastPromptLine) {
    return lines
  }
  const unwrappedEnd = lines.findLastIndex((line) => line.includes(lastPromptLine))
  if (unwrappedEnd !== -1) {
    return lines.slice(unwrappedEnd + 1)
  }
  const rows = lines.map(wordsOf)
  const wrappedEnd = endOfWrapped(lastPromptLine, rows)
  if (wrappedEnd !== -1) {
    return lines.slice(wrappedEnd + 1)
  }
  const promptWords = promptLines.map(wordsOf).join('')
  return lines.filter(
    (line, row) =>
      !promptLines.some((promptLine) => promptLine.startsWith(line)) &&
      !isWrappedEcho(row, rows, promptWords)
  )
}

function markersIn(lines: readonly string[]): ParsedMarker[] {
  return lines.flatMap((line) => markerOf(line) ?? [])
}

/**
 * Scans agent output for loop markers, one per line, in order of appearance.
 * Callers must pass only agent output, never the prompt or preamble they sent.
 */
export function parseLoopMarkers(text: string): ParsedMarker[] {
  return markersIn(normalizedLines(text))
}

/** Scans a raw terminal tail for markers the agent printed, not those in the echoed prompt. */
export function parseAgentTailMarkers(
  tail: string,
  sentPrompt: string | undefined
): ParsedMarker[] {
  return markersIn(agentOutputLines(tail, sentPrompt))
}
