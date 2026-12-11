/** What a chip in chat prose names. Paths are as written, relative to the chat's workspace unless absolute. */
export type NativeChatChipTarget =
  | { kind: 'issue'; key: string }
  | { kind: 'pr'; number: number }
  | { kind: 'commit'; rev: string }
  | { kind: 'path'; path: string; line?: number; column?: number }

export type NativeChatChipKind = NativeChatChipTarget['kind']

/** One recognized mention: `text` is exactly `source.slice(start, end)`, so copying it loses nothing. */
export type NativeChatChipSpan = {
  start: number
  end: number
  text: string
  target: NativeChatChipTarget
}

export type NativeChatChipScanOptions = {
  /**
   * `prose` (default) finds every mention in a plain text run. `inlineCode` treats the text as the
   * content of one inline code span, which becomes a chip only when it is entirely a path or a
   * filename such as `logic.md`; anything else in inline code stays code.
   */
  source?: 'prose' | 'inlineCode'
  /** Only these kinds are returned; overlaps are still settled against every kind. */
  kinds?: readonly NativeChatChipKind[]
}

/**
 * A path with a file extension, optionally followed by `:line` or `:line:col`, and not part of a URL
 * or an email address. A rooted path (`/`, `./`, `../`, `~/`, a drive such as `C:\` or a UNC `\\`)
 * may name a file directly under its root; a relative one needs a separator. Either `/` or `\`
 * separates, since the agent's host writes its own separator. A segment may start with `@`, as
 * scoped packages do, and hold a `+` after its first character, as `c++` does. Group 1 is the
 * path, 2 the line, 3 the column.
 */
export const NATIVE_CHAT_PATH_PATTERN =
  /(?<![\w@/\\.:~-])((?:(?:[A-Za-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/]|[\\/])(?:@?[\w.-][\w.+-]*[\\/])*|(?:@?[\w.-][\w.+-]*[\\/])+)[\w.-][\w.+-]*\.[A-Za-z0-9]{1,8})(?::(\d+)(?::(\d+))?)?(?![\w/\\])/g

const WHOLE_PATH_PATTERN = new RegExp(`^${NATIVE_CHAT_PATH_PATTERN.source}$`)
const FILENAME_PATTERN = /^([\w][\w.-]*\.[A-Za-z][A-Za-z0-9]{0,7})(?::(\d+)(?::(\d+))?)?$/
const ISSUE_PATTERN = /(?<![\w/.#@-])([A-Z][A-Z0-9]{1,5})-([1-9]\d{0,8})(?![\w-]|\.\w)/g
const PR_PATTERN = /(?<![\w/.-])(?:PR|pull request) ?#([1-9]\d{0,8})(?![\w-]|\.\w)/gi
const COMMIT_PATTERN = /(?<![\w/.#@:~-])[0-9a-f]{7,40}(?![\w/-]|\.\w)/g
const URL_PATTERN = /\b(?:[A-Za-z][A-Za-z0-9+.-]*:\/\/|mailto:|www\.)[^\s<>"'`]*/g
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
// a run longer than this cannot hold a chat mention worth a chip and only costs regex time
const MAX_SCAN_LENGTH = 20_000

type Range = { start: number; end: number }

function excludedRanges(text: string): Range[] {
  const ranges: Range[] = []
  for (const pattern of [URL_PATTERN, EMAIL_PATTERN]) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? 0
      ranges.push({ start, end: start + match[0].length })
    }
  }
  return ranges
}

function overlaps(span: Range, ranges: readonly Range[]): boolean {
  return ranges.some((range) => span.start < range.end && range.start < span.end)
}

function positionOf(line: string | undefined, column: string | undefined) {
  return {
    ...(line === undefined ? {} : { line: Number(line) }),
    ...(column === undefined ? {} : { column: Number(column) })
  }
}

function isCommitShaped(hex: string): boolean {
  // all digits reads as a number and all letters as a word, so both stay prose
  return /\d/.test(hex) && /[a-f]/.test(hex)
}

function candidates(text: string): NativeChatChipSpan[] {
  const found: NativeChatChipSpan[] = []
  const add = (start: number, matched: string, target: NativeChatChipTarget) =>
    found.push({ start, end: start + matched.length, text: matched, target })
  for (const match of text.matchAll(NATIVE_CHAT_PATH_PATTERN)) {
    add(match.index ?? 0, match[0], {
      kind: 'path',
      path: match[1] ?? match[0],
      ...positionOf(match[2], match[3])
    })
  }
  for (const match of text.matchAll(ISSUE_PATTERN)) {
    add(match.index ?? 0, match[0], { kind: 'issue', key: match[0] })
  }
  for (const match of text.matchAll(PR_PATTERN)) {
    add(match.index ?? 0, match[0], { kind: 'pr', number: Number(match[1]) })
  }
  for (const match of text.matchAll(COMMIT_PATTERN)) {
    if (isCommitShaped(match[0])) {
      add(match.index ?? 0, match[0], { kind: 'commit', rev: match[0] })
    }
  }
  return found
}

function inlineCodeChip(code: string): NativeChatChipSpan | null {
  if (code.length > MAX_SCAN_LENGTH) {
    return null
  }
  const match = WHOLE_PATH_PATTERN.exec(code) ?? FILENAME_PATTERN.exec(code)
  if (!match) {
    return null
  }
  return {
    start: 0,
    end: code.length,
    text: code,
    target: { kind: 'path', path: match[1] ?? code, ...positionOf(match[2], match[3]) }
  }
}

/**
 * Finds issue keys (`QRK-38`), explicit pull requests (`PR #770`; a bare `#770` is not one),
 * commit-shaped hex (7 to 40 lowercase hex with a digit and a letter) and file paths in one plain
 * text run, returning nonoverlapping spans in order. Mentions inside URLs and email addresses are
 * skipped; links, definitions, math and code are the caller's to skip, since they never reach a
 * plain text run. Recognition only: every span still needs resolving before it is drawn as a chip.
 */
export function scanNativeChatChips(
  text: string,
  options: NativeChatChipScanOptions = {}
): NativeChatChipSpan[] {
  const wanted = options.kinds ? new Set(options.kinds) : null
  if (options.source === 'inlineCode') {
    const chip = inlineCodeChip(text)
    return chip && (!wanted || wanted.has(chip.target.kind)) ? [chip] : []
  }
  if (text.length > MAX_SCAN_LENGTH) {
    return []
  }
  const excluded = excludedRanges(text)
  const ordered = candidates(text)
    .filter((span) => !overlaps(span, excluded))
    .sort((a, b) => a.start - b.start || b.end - a.end)
  const spans: NativeChatChipSpan[] = []
  let cursor = 0
  for (const span of ordered) {
    if (span.start < cursor) {
      continue
    }
    cursor = span.end
    if (!wanted || wanted.has(span.target.kind)) {
      spans.push(span)
    }
  }
  return spans
}

/** A stable string for one target, used to batch lookups and key their results. */
export function nativeChatChipKey(target: NativeChatChipTarget): string {
  switch (target.kind) {
    case 'issue':
      return `issue:${target.key}`
    case 'pr':
      return `pr:${target.number}`
    case 'commit':
      return `commit:${target.rev}`
    case 'path': {
      const line = target.line === undefined ? '' : `:${target.line}`
      const column =
        target.line === undefined || target.column === undefined ? '' : `:${target.column}`
      return `path:${target.path}${line}${column}`
    }
  }
}

/** Reverses {@link nativeChatChipKey}; null for anything it did not produce. */
export function parseNativeChatChipKey(key: string): NativeChatChipTarget | null {
  const separator = key.indexOf(':')
  const kind = key.slice(0, separator)
  const value = key.slice(separator + 1)
  if (separator <= 0 || value === '') {
    return null
  }
  if (kind === 'issue') {
    return { kind, key: value }
  }
  if (kind === 'pr') {
    return /^[1-9]\d{0,8}$/.test(value) ? { kind, number: Number(value) } : null
  }
  if (kind === 'commit') {
    return /^[0-9a-f]{7,40}$/.test(value) ? { kind, rev: value } : null
  }
  if (kind === 'path') {
    const match = /^(.*?)(?::(\d+)(?::(\d+))?)?$/.exec(value)
    const path = match?.[1] ?? value
    return path === '' ? null : { kind, path, ...positionOf(match?.[2], match?.[3]) }
  }
  return null
}

/** Every distinct target in `spans`, first-seen order, as one batch for a lookup. */
export function distinctNativeChatChipTargets(
  spans: readonly NativeChatChipSpan[]
): NativeChatChipTarget[] {
  const byKey = new Map<string, NativeChatChipTarget>()
  for (const span of spans) {
    const key = nativeChatChipKey(span.target)
    if (!byKey.has(key)) {
      byKey.set(key, span.target)
    }
  }
  return [...byKey.values()]
}

/** True for kinds that need a repository: a folder workspace has no pull requests or commits. */
export function isRepositoryOnlyNativeChatChip(target: NativeChatChipTarget): boolean {
  return target.kind === 'pr' || target.kind === 'commit'
}
