import type { RuntimeTerminalRead } from '../../shared/runtime-terminal-contracts'
import { renderedText } from './terminal-rendered-text'

const LIST_MARKER = /^\s*(?:[-*+]|\d+[.)])\s+/
const PROMPT_LINE = /^\s*[›❯]/

function listMarkerEnd(screen: string, position: number): number {
  if (position < screen.length && '-*+'.includes(screen.charAt(position))) {
    return position + 1
  }
  let end = position
  while (
    end < position + 9 &&
    end < screen.length &&
    screen.charAt(end) >= '0' &&
    screen.charAt(end) <= '9'
  ) {
    end += 1
  }
  return end > position && end < screen.length && '.)'.includes(screen.charAt(end)) ? end + 1 : -1
}

/**
 * Whether the question is drawn as one run, in order, however the terminal wrapped it, and no
 * sent prompt follows its last drawing. The last prompt line is the open composer, so it doesn't count.
 */
function screenShowsQuestion(tail: readonly string[], question: string): boolean {
  const lineAt: number[] = []
  let screen = ''
  tail.forEach((line, index) => {
    const squeezed = line.replace(/\s+/g, '')
    screen += squeezed
    for (let offset = 0; offset < squeezed.length; offset += 1) {
      lineAt.push(index)
    }
  })
  const lines = question
    .split('\n')
    .map((line) => line.replace(LIST_MARKER, ''))
    .map((line) => [
      ...new Set(
        [renderedText(line), renderedText(line, { webLinkDestinations: true })].map((drawn) =>
          drawn.replace(/\s+/g, '')
        )
      )
    ])
    .filter(([plain]) => plain !== '')
  if (lines.length === 0) {
    return false
  }
  // positions rather than a RegExp: lines that are also list markers make a RegExp backtrack exponentially
  let positions = new Set(Array.from({ length: screen.length }, (_, index) => index))
  lines.forEach((drawn, lineIndex) => {
    const next = new Set<number>()
    for (const position of positions) {
      const markerEnd = lineIndex === 0 ? -1 : listMarkerEnd(screen, position)
      for (const start of markerEnd === -1 ? [position] : [position, markerEnd]) {
        for (const form of drawn) {
          if (screen.startsWith(form, start)) {
            next.add(start + form.length)
          }
        }
      }
    }
    positions = next
  })
  const lastEnd = positions.size === 0 ? -1 : Math.max(...positions)
  if (lastEnd === -1) {
    return false
  }
  const questionEndLine = lineAt[lastEnd - 1] ?? -1
  const promptLines = tail.flatMap((line, index) => (PROMPT_LINE.test(line) ? [index] : []))
  const composer = promptLines.at(-1)
  return !promptLines.some(
    (index) =>
      index > questionEndLine &&
      index !== composer &&
      (tail[index] ?? '').replace(PROMPT_LINE, '').trim() !== ''
  )
}

export type TerminalAnswerBlocker = 'screen-unavailable' | 'unsent-draft' | 'question-not-shown'

/**
 * Why an answer to `question` must not be typed at this screen; null when it may be. A hook can
 * name another agent's pane, so only the question drawn there shows which agent asked it.
 */
export function terminalAnswerBlocker(
  screen: Pick<RuntimeTerminalRead, 'tail' | 'draft' | 'source'>,
  question: string
): TerminalAnswerBlocker | null {
  if (screen.source !== 'screen') {
    return 'screen-unavailable'
  }
  if (screen.draft?.trim()) {
    return 'unsent-draft'
  }
  return screenShowsQuestion(screen.tail, question) ? null : 'question-not-shown'
}
