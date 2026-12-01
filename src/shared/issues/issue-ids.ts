const DEFAULT_PREFIX = 'ISS'
const PREFIX_LENGTH = 3
const MAX_PREFIX_LENGTH = 6
const DISPLAY_ID_PATTERN = /^([A-Z][A-Z0-9]{1,5})-(D?)(\d+)$/
const MAX_WORKTREE_NAME_LENGTH = 60
const MAX_WORKTREE_NAME_WORDS = 5

// legacy ledger entries were `bug-12`; they resolve only as aliases, never as display ids
const LEGACY_LEDGER_PREFIXES: ReadonlySet<string> = new Set(['BUG'])

const VOWELS = new Set(['A', 'E', 'I', 'O', 'U'])

export const ISSUE_ID_REGEX = /\b([A-Za-z][A-Za-z0-9]{1,5})-(\d+)\b/g

export const CLOSING_WORD_REGEX =
  /\b(?:fixes|fixed|fix|closes|closed|close|resolves|resolved|resolve)\b:?\s+/i

const ID_SOURCE = '[A-Za-z][A-Za-z0-9]{1,5}-\\d+\\b'
const CLOSING_LIST_REGEX = new RegExp(
  `${CLOSING_WORD_REGEX.source}(${ID_SOURCE}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${ID_SOURCE})*)`,
  'gi'
)

/** Default project prefix: first letter plus following consonants, padded with letters, else `ISS`. */
export function deriveIssuePrefix(displayName: string): string {
  const upper = displayName.toUpperCase()
  const start = upper.search(/[A-Z]/)
  if (start === -1) {
    return DEFAULT_PREFIX
  }
  const taken = new Set<number>([start])
  let prefix = upper[start]
  for (let i = start + 1; i < upper.length && prefix.length < PREFIX_LENGTH; i++) {
    const ch = upper[i]
    const isLetter = ch >= 'A' && ch <= 'Z'
    const isDigit = ch >= '0' && ch <= '9'
    if ((isLetter && !VOWELS.has(ch)) || isDigit) {
      prefix += ch
      taken.add(i)
    }
  }
  for (let i = start + 1; i < upper.length && prefix.length < PREFIX_LENGTH; i++) {
    const ch = upper[i]
    if (!taken.has(i) && ch >= 'A' && ch <= 'Z') {
      prefix += ch
      taken.add(i)
    }
  }
  return prefix.length < 2 ? DEFAULT_PREFIX : prefix
}

/** `base` if free, else base+2, base+3, ... truncated so the result stays a valid prefix. */
export function nextFreePrefix(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) {
    return base
  }
  for (let n = 2; ; n++) {
    const suffix = String(n)
    const candidate = base.slice(0, MAX_PREFIX_LENGTH - suffix.length) + suffix
    if (!taken.has(candidate)) {
      return candidate
    }
  }
}

export function formatIssueId(prefix: string, n: number): string {
  return `${prefix}-${n}`
}

export function formatDecisionId(prefix: string, n: number): string {
  return `${prefix}-D${n}`
}

export function parseIssueDisplayId(
  id: string
): { prefix: string; number: number; decision: boolean } | null {
  const match = DISPLAY_ID_PATTERN.exec(id.trim().toUpperCase())
  if (!match || LEGACY_LEDGER_PREFIXES.has(match[1])) {
    return null
  }
  const number = Number(match[3])
  if (!Number.isSafeInteger(number) || number < 1) {
    return null
  }
  return { prefix: match[1], number, decision: match[2] === 'D' }
}

/** Unique uppercased issue ids (never decision ids) carrying `prefix`, in first-seen order. */
export function findIssueIdsInText(text: string, prefix: string): string[] {
  const wanted = prefix.toUpperCase()
  const found = new Set<string>()
  for (const match of text.matchAll(ISSUE_ID_REGEX)) {
    if (match[1].toUpperCase() === wanted) {
      found.add(`${wanted}-${match[2]}`)
    }
  }
  return [...found]
}

/** Ids named right after a closing word, including `fixes A-1, A-2 and A-3` lists. */
export function findClosingIssueIds(text: string, prefix: string): string[] {
  const found = new Set<string>()
  for (const list of text.matchAll(CLOSING_LIST_REGEX)) {
    for (const id of findIssueIdsInText(list[1], prefix)) {
      found.add(id)
    }
  }
  return [...found]
}

/** Worktree directory name: lowercase id plus the first few title words. */
export function issueWorktreeName(id: string, title: string): string {
  const words = title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0)
    .slice(0, MAX_WORKTREE_NAME_WORDS)
  return [id.toLowerCase(), ...words]
    .join('-')
    .slice(0, MAX_WORKTREE_NAME_LENGTH)
    .replace(/-+$/, '')
}
