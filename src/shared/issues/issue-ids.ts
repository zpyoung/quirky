const PREFIX_LENGTH = 3
const MAX_PREFIX_LENGTH = 6
const MAX_WORKTREE_NAME_LENGTH = 60
const MAX_WORKTREE_NAME_WORDS = 5

const issuePattern = String.raw`([A-Za-z][A-Za-z0-9]{1,5})-(\d+)\b`

export const ISSUE_ID_REGEX = new RegExp(String.raw`\b${issuePattern}`, 'g')
export const CLOSING_WORD_REGEX =
  /\b(?:fixes|fixed|fix|closes|closed|close|resolves|resolved|resolve)\b:?\s+/i

const closingList = new RegExp(
  String.raw`${CLOSING_WORD_REGEX.source}(${issuePattern}(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)${issuePattern})*)`,
  'gi'
)

/** Build a prefix from the first ASCII letter after uppercasing, favoring consonants and digits. */
export function deriveIssuePrefix(displayName: string): string {
  const name = displayName.toUpperCase()
  const initial = /[A-Z]/.exec(name)
  if (!initial) {
    return 'ISS'
  }

  let prefix = initial[0]
  let vowels = ''
  for (
    let index = initial.index + 1;
    index < name.length && prefix.length < PREFIX_LENGTH;
    index++
  ) {
    const character = name[index]
    if ('AEIOU'.includes(character)) {
      if (vowels.length < PREFIX_LENGTH - 1) {
        vowels += character
      }
    } else if (/[A-Z0-9]/.test(character)) {
      prefix += character
    }
  }
  prefix = (prefix + vowels).slice(0, PREFIX_LENGTH)
  return prefix.length > 1 ? prefix : 'ISS'
}

/** Resolve collisions with numeric suffixes starting at 2, trimming the base to fit. */
export function nextFreePrefix(base: string, taken: ReadonlySet<string>): string {
  let prefix = base
  for (let number = 2; taken.has(prefix); number++) {
    const suffix = String(number)
    prefix = base.slice(0, MAX_PREFIX_LENGTH - suffix.length) + suffix
  }
  return prefix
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
  const match = /^([A-Z][A-Z0-9]{1,5})-(D?)(\d+)$/.exec(id.trim().toUpperCase())
  // legacy ledger entries were `bug-12`; they resolve only as aliases, never as display ids
  if (!match || match[1] === 'BUG') {
    return null
  }
  const [, prefix, marker, digits] = match
  const number = Number(digits)
  if (!Number.isSafeInteger(number) || number < 1) {
    return null
  }
  return { prefix, number, decision: marker === 'D' }
}

function collectIssueIds(text: string, prefix: string, ids = new Set<string>()): Set<string> {
  const wanted = prefix.toUpperCase()
  for (const [, project, digits] of text.matchAll(ISSUE_ID_REGEX)) {
    if (project.toUpperCase() === wanted) {
      ids.add(`${wanted}-${digits}`)
    }
  }
  return ids
}

/** Return uppercase issue IDs for the given prefix in first-mention order, without repeats. */
export function findIssueIdsInText(text: string, prefix: string): string[] {
  return [...collectIssueIds(text, prefix)]
}

/** Collect issue IDs from comma- or “and”-separated lists introduced by closing verbs. */
export function findClosingIssueIds(text: string, prefix: string): string[] {
  const ids = new Set<string>()
  for (const [, list] of text.matchAll(closingList)) {
    collectIssueIds(list, prefix, ids)
  }
  return [...ids]
}

/** Make a lowercase directory name capped at 60 characters and five title words. */
export function issueWorktreeName(id: string, title: string): string {
  const words = title.toLowerCase().match(/[a-z0-9]+/g) ?? []
  return [id.toLowerCase(), ...words.slice(0, MAX_WORKTREE_NAME_WORDS)]
    .join('-')
    .slice(0, MAX_WORKTREE_NAME_LENGTH)
    .replace(/-+$/, '')
}
