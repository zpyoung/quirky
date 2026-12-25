import type { Options as RemarkFrontMatterOptions } from 'remark-frontmatter'
import {
  detectDominantEol,
  restoreEol,
  toLf,
  type MarkdownLineEnding
} from '../../../../shared/markdown-line-endings'

const FRONTMATTER_RE = /^\uFEFF?(---|\+\+\+)\r?\n(?:[\s\S]*?\r?\n)?\1(?:\r?\n|$)/
// Parsers must accept the same --- (YAML) and +++ (TOML) blocks as FRONTMATTER_RE.
export const MARKDOWN_FRONT_MATTER_FORMATS: RemarkFrontMatterOptions = ['yaml', 'toml']

export type FrontMatter = {
  /** The full raw front-matter block including delimiters and trailing newline. */
  raw: string
  /** The document body after the front-matter block. */
  body: string
}

/**
 * Extracts a YAML (`---`) or TOML (`+++`) front-matter block from the start
 * of a markdown document. Returns null if no front-matter is present.
 */
export function extractFrontMatter(content: string): FrontMatter | null {
  const match = content.match(FRONTMATTER_RE)
  if (!match) {
    return null
  }

  const raw = match[0]
  const body = content.slice(raw.length)

  return { raw, body }
}

// The rich editor picks its line ending from the body alone, so a CRLF front matter doc is edited in LF and rejoined with CRLF.
export function frontMatterRichEditing(frontMatter: FrontMatter): {
  body: string
  join: (body: string) => string
} {
  const { raw, body: sourceBody } = frontMatter
  const crlfDocument =
    frontMatterLineEnding(raw) === '\r\n' &&
    (!sourceBody.includes('\n') || detectDominantEol(sourceBody) === '\r\n')
  if (!crlfDocument) {
    return { body: sourceBody, join: (body) => prependFrontMatter(raw, body) }
  }
  const editorBody = toLf(sourceBody)
  return {
    body: editorBody,
    // Why: an unedited save must keep stray bare LFs of a mostly CRLF body as they are on disk.
    join: (body) =>
      body === editorBody
        ? `${raw}${sourceBody}`
        : prependFrontMatter(raw, restoreEol(toLf(body), '\r\n'))
  }
}

/**
 * Re-assembles a full markdown document from a raw front-matter block and body.
 * Ensures exactly one newline separates the front-matter block from the body.
 */
export function prependFrontMatter(raw: string, body: string): string {
  // Why: the raw block may or may not end with a newline; add one only when absent so repeated
  // saves do not accumulate blank lines.
  const normalizedRaw = raw.endsWith('\n') ? raw : `${raw}${frontMatterLineEnding(raw)}`
  return `${normalizedRaw}${body}`
}

function frontMatterLineEnding(raw: string): MarkdownLineEnding {
  return /^[^\n]*\r\n/.test(raw) ? '\r\n' : '\n'
}

export function markdownFrontMatterInner(frontMatter: FrontMatter | null): string {
  return (
    frontMatter?.raw
      .replace(/^\uFEFF?(?:---|\+\+\+)\r?\n/, '')
      .replace(/\r?\n(?:---|\+\+\+)\r?\n?$/, '')
      .trim() ?? ''
  )
}
