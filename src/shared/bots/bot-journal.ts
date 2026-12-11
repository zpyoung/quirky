import { BOT_TEXT_MAX } from './bot-limits'
import { memoryDate } from './bot-memory-lines'
import type { BotItem } from './bot-types'

/** Journal text: no brackets, quotes or pipes that could pass for structure, one line, capped. */
export function cleanJournalText(text: string): string {
  return text
    .replace(/[[\]\\`"|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, BOT_TEXT_MAX)
}

const ASKER_NOTE: Record<BotItem['askedBy'], string | null> = {
  owner: null,
  avatar: 'asked by the avatar',
  timer: 'from a timer',
  outsider: 'asked by an outsider',
  review: 'from a hosted review',
  'pull-request': 'from a pull request'
}

/**
 * The one line Quirky writes when an item closes. The system writes it, never the model, so a
 * later chat can trust it: `- YYYY-MM-DD | item #12 | done | <title>[ | <note>][ | <asker>]`.
 */
export function journalLine(item: BotItem, closedAt: number): string {
  const fields = [memoryDate(closedAt), `item #${item.number}`, item.status, item.title]
  if (item.closeNote !== null && item.closeNote.trim().length > 0) {
    fields.push(item.closeNote)
  }
  const asker = item.asker === undefined ? ASKER_NOTE[item.askedBy] : `asked by ${item.asker}`
  if (asker !== null) {
    fields.push(asker)
  }
  const [date, ...rest] = fields
  return `- ${[date, ...rest.map(cleanJournalText)].join(' | ')}`
}

/** The journal file a line belongs in: `memory/journal/YYYY-MM.md`. */
export function journalMonth(line: string): string | null {
  const match = /^- (\d{4}-\d{2})-\d{2} \|/.exec(line)
  return match ? match[1] : null
}

/** What makes two journal lines the same close: the date and item number. */
function closeKey(line: string): string | null {
  const match = /^- (\d{4}-\d{2}-\d{2}) \| (item #\d+) \|/.exec(line)
  return match ? `${match[1]} | ${match[2]}` : null
}

/** A month's journal with `line` appended, or unchanged when that close is already written. */
export function withJournalLine(existing: string | null, month: string, line: string): string {
  const key = closeKey(line)
  const base = existing ?? `# Journal ${month}\n`
  if (key !== null && base.split(/\r?\n/).some((candidate) => closeKey(candidate) === key)) {
    return base
  }
  return `${base.replace(/\s*$/, '\n')}${line}\n`
}

/** The newest journal lines across months, oldest first, for a chat's seed. */
export function recentJournalLines(months: readonly string[], limit: number): string[] {
  const lines = months.flatMap((content) =>
    content.split(/\r?\n/).filter((line) => closeKey(line) !== null)
  )
  return lines.slice(Math.max(lines.length - limit, 0))
}
