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

/**
 * The agent's own output, one cleaned line each, without the echo of the prompt that was sent.
 * Everything up to the echo's last line is dropped; when the echo cannot be located (scrolled off
 * or re-wrapped), the lines that the prompt itself contains are dropped instead.
 */
export function agentOutputLines(output: string, sentPrompt: string | undefined): string[] {
  const lines = normalizedLines(output)
  const promptLines = normalizedLines(sentPrompt ?? '').filter((line) => line !== '')
  const lastPromptLine = promptLines.at(-1)
  if (!lastPromptLine) {
    return lines
  }
  const echoEnd = lines.findLastIndex((line) => line.includes(lastPromptLine))
  return echoEnd === -1
    ? lines.filter((line) => !promptLines.some((promptLine) => promptLine.startsWith(line)))
    : lines.slice(echoEnd + 1)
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
