// The `@@` peer mention grammar, shared by the desktop composer, the phone and the host so the three
// never disagree on what a message mentions. Pure: no platform imports.

/** `(?<=^|\s)` spelled as a consumed group: lookbehind is not available on every JS engine the
 *  phone runs. The diff hunk header `@@ -12,4 +12,6 @@` never matches, since a name character must
 *  follow `@@`. */
const MENTION =
  /(^|\s)@@([a-z0-9][a-z0-9_-]{0,31}(?:\/[A-Za-z0-9._:-]*[A-Za-z0-9])?)(?=[\s,;:!?.)]|$)/g

const PARTIAL_MENTION = /(?:^|\s)@@((?:[a-z0-9][a-z0-9_-]{0,31}(?:\/[A-Za-z0-9._:-]*)?)?)$/

const FENCE_LINE = /^ {0,3}```/

const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@$/

export type PeerMention = { token: string; from: number; to: number }

/** The [start, end) ranges of fenced code blocks, an unclosed fence running to the end. */
function fencedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = []
  let openAt: number | null = null
  let lineStart = 0
  while (lineStart <= text.length) {
    const newline = text.indexOf('\n', lineStart)
    const lineEnd = newline === -1 ? text.length : newline
    if (FENCE_LINE.test(text.slice(lineStart, lineEnd))) {
      if (openAt === null) {
        openAt = lineStart
      } else {
        ranges.push([openAt, lineEnd])
        openAt = null
      }
    }
    if (newline === -1) {
      break
    }
    lineStart = newline + 1
  }
  if (openAt !== null) {
    ranges.push([openAt, text.length])
  }
  return ranges
}

function insideFence(ranges: [number, number][], position: number): boolean {
  return ranges.some(([start, end]) => position >= start && position <= end)
}

/**
 * The `@@` query being typed at the caret, for the picker. `from` is the `@@`, `to` the caret.
 * Null when the caret is not right after a mention in progress, including inside fenced code and
 * right after the closing `@@` of a pasted diff hunk header.
 * Callers check this before the single-`@` file trigger, which it takes precedence over.
 */
export function detectPeerMentionTrigger(
  text: string,
  caret: number
): { query: string; from: number; to: number } | null {
  if (caret < 0 || caret > text.length) {
    return null
  }
  const match = PARTIAL_MENTION.exec(text.slice(0, caret))
  if (!match) {
    return null
  }
  const query = match[1] ?? ''
  const from = caret - query.length - 2
  const lineStart = text.lastIndexOf('\n', from - 1) + 1
  if (query === '' && HUNK_HEADER.test(text.slice(lineStart, caret))) {
    return null
  }
  return insideFence(fencedRanges(text), from) ? null : { query, from, to: caret }
}

/**
 * Every peer mention in a message, outside fenced code, and the message with them removed. A comma
 * or colon right after a mention goes with it, so `@@neon, is this safe?` leaves `is this safe?`.
 */
export function parsePeerMentions(text: string): { mentions: PeerMention[]; body: string } {
  const fences = fencedRanges(text)
  const mentions: PeerMention[] = []
  for (const match of text.matchAll(MENTION)) {
    const token = match[2]
    if (token === undefined) {
      continue
    }
    const from = (match.index ?? 0) + (match[1]?.length ?? 0)
    if (!insideFence(fences, from)) {
      mentions.push({ token, from, to: from + 2 + token.length })
    }
  }
  let body = ''
  let cursor = 0
  for (const mention of mentions) {
    body += text.slice(cursor, mention.from)
    cursor = mention.to
    if (text.charAt(cursor) === ',' || text.charAt(cursor) === ':') {
      cursor += 1
    }
    while (text.charAt(cursor) === ' ' || text.charAt(cursor) === '\t') {
      cursor += 1
    }
  }
  body += text.slice(cursor)
  return { mentions, body: mentions.length === 0 ? text : body.trim() }
}
