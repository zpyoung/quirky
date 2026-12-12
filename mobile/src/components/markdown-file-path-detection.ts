// Conservative detection of file-path-like tokens inside an inline markdown text
// run, so the chat view can render them as tappable (opening the mobile file
// viewer). We deliberately favor precision over recall: a missed path is a minor
// annoyance, but a false positive on prose or a version number is a broken tap.

import { parseFileLinkLocation } from '../../../src/shared/file-link-location'
import { scanNativeChatChips } from '../../../src/shared/native-chat-chip-scan'

export type FilePathSegment =
  | { type: 'text'; value: string }
  | { type: 'file'; value: string; path: string }

// Common source/code/config extensions we treat as openable file paths. Kept
// explicit (rather than "any extension") so prose like "etc." or "e.g." and
// domain-ish tokens like "example.com" don't get matched.
const FILE_EXTENSIONS = [
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'css',
  'scss',
  'sass',
  'less',
  'html',
  'htm',
  'md',
  'mdx',
  'markdown',
  'txt',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'kts',
  'swift',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'cs',
  'php',
  'sh',
  'bash',
  'zsh',
  'fish',
  'yml',
  'yaml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'lock',
  'sql',
  'graphql',
  'gql',
  'proto',
  'xml',
  'svg',
  'vue',
  'svelte',
  'astro',
  'dart',
  'ex',
  'exs',
  'erl',
  'lua',
  'pl',
  'r',
  'scala',
  'clj',
  'gradle',
  'dockerfile',
  'gitignore',
  'npmrc'
] as const

const EXTENSION_SET = new Set<string>(FILE_EXTENSIONS)

// POSIX only (Quirky is macOS-only): '/' is the sole separator, so backslash
// paths can never match as a whole; the boundary guard in
// detectFilePathSegments also rejects suffixes of drive/UNC/backslash tokens.
// The optional tail captures only bounded agent-style :line(:col) citations.
const CANDIDATE_PATTERN =
  /(?:(?:\/|\.{1,2}\/)(?:[\w.@~+-]+\/)*|(?:[\w.@~+-]+\/)+)[\w.@+-]+\.[A-Za-z0-9]+(?::[1-9]\d*(?::[1-9]\d*)?(?![\w@%]))?/g

// A path candidate in chat prose is short; a much longer run can't hold one worth
// linkifying but can push CANDIDATE_PATTERN into super-linear backtracking, so we
// skip detection entirely above this cap.
const MAX_DETECTION_LENGTH = 2000

// A mid-token '@' (one preceded by a non-separator) marks an email or git URL such
// as git@github.com; a segment-leading '@' is a scoped package dir (@scope/…) and
// stays eligible.
function hasMidTokenAt(candidate: string): boolean {
  return /[^/]@/.test(candidate)
}

/**
 * Split an agent-style `path:line(:col)` citation into its parts. Non-POSIX
 * shapes (drive, UNC, or backslash paths) are returned untouched: only a
 * trailing all-digit suffix on a POSIX path is treated as a line ref.
 */
export function splitFilePathLineSuffix(pathText: string): {
  path: string
  line: number | null
  column: number | null
} {
  if (pathText.includes('\\') || pathText.startsWith('//') || /^[A-Za-z]:/.test(pathText)) {
    return { path: pathText, line: null, column: null }
  }
  const parsed = parseFileLinkLocation(pathText)
  if (!parsed || (parsed.line === null && parsed.column === null)) {
    return { path: pathText, line: null, column: null }
  }
  return {
    path: parsed.pathText,
    line: parsed.line,
    column: parsed.column
  }
}

function isOpenablePath(pathText: string): boolean {
  // A :line(:col) tail is part of the citation, not the file name.
  const { path: candidate } = splitFilePathLineSuffix(pathText)
  // POSIX shapes only: reject drive, UNC, and backslash paths outright so no
  // suffix of one is ever treated as openable.
  if (candidate.includes('\\') || candidate.startsWith('//') || /^[A-Za-z]:/.test(candidate)) {
    return false
  }
  // Reject anything URL-ish or scheme-bearing — those are handled as web links.
  if (candidate.includes('://') || hasMidTokenAt(candidate)) {
    return false
  }
  // Must contain a separator (a bare "file.ts" is too ambiguous in prose).
  if (!candidate.includes('/')) {
    return false
  }
  const lastSegment = candidate.slice(candidate.lastIndexOf('/') + 1)
  const dot = lastSegment.lastIndexOf('.')
  // A leading-dot dotfile in the final segment (e.g. ".env") has no extension to
  // anchor on; require a real name.ext shape.
  if (dot <= 0) {
    return false
  }
  const ext = lastSegment.slice(dot + 1).toLowerCase()
  if (!EXTENSION_SET.has(ext)) {
    return false
  }
  // Guard against version-number-ish tails ("1.2.3" style) where the "extension"
  // is purely numeric — those aren't files.
  if (/^\d+$/.test(ext)) {
    return false
  }
  return true
}

// Strip the leading ./ marker so callers receive a clean worktree-relative path,
// while keeping ../ (which is meaningful) intact.
export function normalizeFilePath(path: string): string {
  return path.replace(/^\.\//, '')
}

/**
 * Given a plain inline text run, return ordered segments marking which substrings
 * are openable file paths. Non-path text is preserved verbatim so the renderer can
 * reassemble the run exactly. Returns a single text segment when nothing matches.
 */
export function detectFilePathSegments(text: string): FilePathSegment[] {
  // Every real match ends in a name.ext, so a dot is mandatory; skip the regex when
  // there is none, or when the run is too long to hold a chat path but long enough
  // to drive CANDIDATE_PATTERN into super-linear backtracking.
  if (text.length > MAX_DETECTION_LENGTH || !text.includes('.')) {
    return [{ type: 'text', value: text }]
  }
  const segments: FilePathSegment[] = []
  let lastIndex = 0
  let match: RegExpExecArray | null
  CANDIDATE_PATTERN.lastIndex = 0

  while ((match = CANDIDATE_PATTERN.exec(text))) {
    const candidate = match[0]
    // Skip candidates that are part of a URL: a scheme colon, a domain tail, or
    // a preceding slash (the leading slash of an absolute path is part of the
    // match itself, so prev '/' means a '://' or '//' remainder, not a path).
    const prev = match.index > 0 ? text[match.index - 1]! : ''
    if (prev === ':' || prev === '/' || prev === '\\' || prev === '%' || /[\w.@]/.test(prev)) {
      continue
    }
    if (!isOpenablePath(candidate)) {
      continue
    }
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: text.slice(lastIndex, match.index) })
    }
    segments.push({ type: 'file', value: candidate, path: normalizeFilePath(candidate) })
    lastIndex = match.index + candidate.length
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', value: text.slice(lastIndex) })
  }
  // Collapse to a single text segment for the common no-match case.
  if (segments.length === 0) {
    return [{ type: 'text', value: text }]
  }
  return segments
}

/**
 * True when an inline-code span's entire content is a single openable file path
 * (e.g. `src/app/Main.tsx`). Code spans are a strong signal, so we also accept a
 * bare `file.ts` here even without a slash.
 */
export function isFilePathCodeSpan(code: string): boolean {
  const trimmed = code.trim()
  if (!trimmed || /\s/.test(trimmed)) {
    return false
  }
  if (trimmed.includes('://') || hasMidTokenAt(trimmed)) {
    return false
  }
  if (isOpenablePath(trimmed)) {
    return true
  }
  // Separator-less code span: accept a clean name.ext (with an optional
  // :line(:col) citation tail) and a known extension.
  const { path } = splitFilePathLineSuffix(trimmed)
  if (path.includes('/')) {
    return false
  }
  const dot = path.lastIndexOf('.')
  if (dot <= 0) {
    return false
  }
  const name = path.slice(0, dot)
  const ext = path.slice(dot + 1).toLowerCase()
  if (/[^\w.@+-]/.test(name)) {
    return false
  }
  return EXTENSION_SET.has(ext)
}

/**
 * {@link detectFilePathSegments} for chat prose: the shared chip scanner finds the path spans, so
 * phone and desktop agree on where a path starts and ends, and this file's extension rules still
 * decide which of them are openable.
 */
export function detectChatFilePathSegments(text: string): FilePathSegment[] {
  const segments: FilePathSegment[] = []
  let cursor = 0
  for (const span of scanNativeChatChips(text, { kinds: ['path'] })) {
    if (!isOpenablePath(span.text)) {
      continue
    }
    if (span.start > cursor) {
      segments.push({ type: 'text', value: text.slice(cursor, span.start) })
    }
    segments.push({ type: 'file', value: span.text, path: normalizeFilePath(span.text) })
    cursor = span.end
  }
  if (cursor < text.length || segments.length === 0) {
    segments.push({ type: 'text', value: text.slice(cursor) })
  }
  return segments
}
