import { BOT_MEMORY_LINE_CAP } from './bot-limits'

export const BOT_MEMORY_SEED = '# Memory\n\nOne line per fact, newest first.\n'
const SEED_INTRO = 'One line per fact, newest first.'
const SOURCE_MARK = ' · from: '

/** One fact line of MEMORY.md, as a tidy-up and the memory verbs compare it. */
export type BotMemoryFact = {
  raw: string
  date: string | null
  text: string
  source: string | null
  /** The words, whitespace collapsed: two lines with the same key are the same fact. */
  key: string
}

const HEADING = /^#{1,6}(\s|$)/
const FENCE = /^\s*(```|~~~)/
const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})(?::|\s+-\s+|\s+—\s+|\s+)(.*)$/
const SECRET_LIKE = [
  /\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S{6,}/i
]

/** True for a line that looks like it carries a credential; memory never stores one. */
export function looksSecret(line: string): boolean {
  return SECRET_LIKE.some((pattern) => pattern.test(line))
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The fact a line states, or null for a heading, blank, comment, rule, table row or fenced line. */
export function parseMemoryFact(raw: string): BotMemoryFact | null {
  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    HEADING.test(trimmed) ||
    trimmed.startsWith('<!--') ||
    trimmed.startsWith('|') ||
    /^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) ||
    trimmed === SEED_INTRO
  ) {
    return null
  }
  let body = trimmed.replace(/^[-*]\s+/, '')
  let source: string | null = null
  const sourceAt = body.lastIndexOf(SOURCE_MARK)
  if (sourceAt !== -1) {
    source = body.slice(sourceAt + SOURCE_MARK.length).trim() || null
    body = body.slice(0, sourceAt)
  }
  let date: string | null = null
  const dated = DATE_PREFIX.exec(body)
  if (dated) {
    date = dated[1]
    body = dated[2]
  }
  const text = collapse(body)
  return text.length === 0 ? null : { raw, date, text, source, key: text.toLowerCase() }
}

/** Every fact line in order, skipping fenced blocks. */
export function memoryFacts(content: string): BotMemoryFact[] {
  const facts: BotMemoryFact[] = []
  let fenced = false
  for (const line of content.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) {
      continue
    }
    const fact = parseMemoryFact(line)
    if (fact !== null) {
      facts.push(fact)
    }
  }
  return facts
}

/** The lines a chat loads: the first 200, with a note when more exist. */
export function loadedMemory(content: string): string {
  const lines = content.trimEnd().split(/\r?\n/)
  if (lines.length <= BOT_MEMORY_LINE_CAP) {
    return lines.join('\n')
  }
  const more = lines.length - BOT_MEMORY_LINE_CAP
  return [
    ...lines.slice(0, BOT_MEMORY_LINE_CAP),
    `(${more} more line${more === 1 ? '' : 's'} in MEMORY.md not loaded)`
  ].join('\n')
}

/** A local YYYY-MM-DD for a memory or journal line. */
export function memoryDate(at: number): string {
  const date = new Date(at)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** A new memory line, dated, with where it came from. */
export function memoryLine(text: string, at: number, source: string): string {
  return `- ${memoryDate(at)} ${collapse(text)}${SOURCE_MARK}${collapse(source)}`
}

/**
 * MEMORY.md with `line` added under the heading block, newest first. Unchanged when the same fact
 * is already there.
 */
export function withMemoryLine(content: string, line: string): string {
  const fact = parseMemoryFact(line)
  if (fact === null || memoryFacts(content).some((existing) => existing.key === fact.key)) {
    return content
  }
  const lines = content.replace(/\s+$/, '').split(/\r?\n/)
  let insertAt = 0
  while (insertAt < lines.length && parseMemoryFact(lines[insertAt]) === null) {
    insertAt += 1
  }
  lines.splice(insertAt, 0, line)
  return `${lines.join('\n')}\n`
}

/** MEMORY.md with every line stating the fact `text` removed, and how many went. */
export function withoutMemoryFact(
  content: string,
  text: string
): { content: string; removed: string[] } {
  const key = collapse(text).toLowerCase()
  const removed: string[] = []
  const kept = content.split(/\r?\n/).filter((line) => {
    const fact = parseMemoryFact(line)
    if (fact !== null && fact.key === key) {
      removed.push(line)
      return false
    }
    return true
  })
  return { content: kept.join('\n'), removed }
}
