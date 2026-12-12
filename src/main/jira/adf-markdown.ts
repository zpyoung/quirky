import { escapeMarkdownLinkDestination } from './adf-media-destination'
import { applyAdfTextMarks, joinAdfInlineMarkdown, renderUnmarkedAdfText } from './adf-text-marks'

type JiraAdfRecord = Record<string, unknown>

type MarkdownBlock = {
  kind: 'block' | 'list'
  text: string
}

export type JiraAdfMediaAttrs = {
  id?: string
  url?: string
  alt?: string
  type?: string
}

/** Returns markdown for a media node (usually `![alt](src)`), or null to fall back. */
export type JiraAdfMediaResolver = (attrs: JiraAdfMediaAttrs) => string | null

export type AdfToMarkdownOptions = {
  resolveMedia?: JiraAdfMediaResolver
}

function asRecord(value: unknown): JiraAdfRecord {
  return value && typeof value === 'object' ? (value as JiraAdfRecord) : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

function headingLevel(value: unknown): number {
  return Math.min(Math.max(positiveInteger(value, 1), 1), 6)
}

export function escapeMarkdownAlt(text: string): string {
  return text.replace(/[[\]]/g, '')
}

function mediaAttrsFromRecord(record: JiraAdfRecord): JiraAdfMediaAttrs {
  const attrs = asRecord(record.attrs)
  return {
    id: asString(attrs.id) || undefined,
    url: asString(attrs.url) || undefined,
    alt: asString(attrs.alt) || asString(attrs.name) || undefined,
    type: asString(attrs.type) || undefined
  }
}

export function unresolvedMediaPlaceholder(attrs: JiraAdfMediaAttrs): string {
  const label = escapeMarkdownAlt(attrs.alt?.trim() || 'Image')
  // Why: keep a visible marker when media cannot be downloaded so screenshots
  // are not silently dropped from the issue body.
  return `*[${label}]*`
}

/** Collect media attrs in document order (read-only; separate from adfToMarkdownText). */
export function collectAdfMediaAttrs(value: unknown): JiraAdfMediaAttrs[] {
  const collected: JiraAdfMediaAttrs[] = []

  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') {
      return
    }
    if (Array.isArray(node)) {
      for (const child of node) {
        walk(child)
      }
      return
    }
    const record = node as JiraAdfRecord
    if (record.type === 'media' || record.type === 'mediaInline') {
      collected.push(mediaAttrsFromRecord(record))
    }
    walk(record.content)
  }

  walk(value)
  return collected
}

function renderMediaMarkdown(
  record: JiraAdfRecord,
  options: AdfToMarkdownOptions | undefined
): string {
  const attrs = mediaAttrsFromRecord(record)
  const resolved = options?.resolveMedia?.(attrs)
  if (resolved) {
    return resolved
  }
  if (attrs.url && /^https?:\/\//i.test(attrs.url)) {
    const safeUrl = escapeMarkdownLinkDestination(attrs.url)
    if (!safeUrl) {
      return unresolvedMediaPlaceholder(attrs)
    }
    return `![${escapeMarkdownAlt(attrs.alt?.trim() || 'Image')}](${safeUrl})`
  }
  return unresolvedMediaPlaceholder(attrs)
}

function renderInline(node: unknown, options?: AdfToMarkdownOptions): string {
  if (!node) {
    return ''
  }
  if (typeof node === 'string') {
    return node
  }
  if (Array.isArray(node)) {
    const fragments: { markdown: string; marks: unknown }[] = []
    let plainRuns: string[] | undefined
    for (const child of node) {
      const record = asRecord(child)
      if (
        record.type === 'text' &&
        typeof record.text === 'string' &&
        asArray(record.marks).length === 0
      ) {
        plainRuns ??= []
        plainRuns.push(record.text)
        continue
      }
      if (plainRuns) {
        fragments.push({ markdown: renderUnmarkedAdfText(plainRuns.join('')), marks: undefined })
        plainRuns = undefined
      }
      fragments.push({ markdown: renderInline(child, options), marks: record.marks })
    }
    if (plainRuns) {
      fragments.push({ markdown: renderUnmarkedAdfText(plainRuns.join('')), marks: undefined })
    }
    return joinAdfInlineMarkdown(fragments)
  }
  if (typeof node !== 'object') {
    return ''
  }

  const record = node as JiraAdfRecord
  if (typeof record.text === 'string') {
    return applyAdfTextMarks(record.text, record.marks)
  }
  if (record.type === 'hardBreak') {
    return '\n'
  }
  // Why: Jira pastes screenshots as media/mediaInline ADF nodes; without this
  // branch they collapse to empty strings and disappear from the UI.
  if (record.type === 'media' || record.type === 'mediaInline') {
    return renderMediaMarkdown(record, options)
  }

  if (record.type === 'date') {
    return renderDatePill(record)
  }

  const attrs = asRecord(record.attrs)
  const fallbackText = asString(attrs.text) || asString(attrs.shortName) || asString(attrs.url)
  if (fallbackText) {
    return fallbackText
  }

  return renderInline(record.content, options)
}

// Date pills carry epoch milliseconds in attrs.timestamp; show them as UTC calendar dates.
function renderDatePill(record: JiraAdfRecord): string {
  const timestamp = asString(asRecord(record.attrs).timestamp).trim()
  if (!/^-?\d+$/.test(timestamp)) {
    return ''
  }
  const date = new Date(Number(timestamp))
  return Number.isFinite(date.getTime()) ? date.toISOString().split('T')[0] : ''
}

function joinBlocks(blocks: MarkdownBlock[]): string {
  return blocks
    .map((block) => block.text)
    .filter((text) => text.length > 0)
    .join('\n\n')
}

function renderBlocks(content: unknown, options?: AdfToMarkdownOptions): MarkdownBlock[] {
  return asArray(content)
    .map((node) => renderBlock(node, options))
    .filter((block) => block.text.length > 0)
}

function renderListItem(node: unknown, prefix: string, options?: AdfToMarkdownOptions): string {
  const blocks = renderBlocks(asRecord(node).content, options)
  if (blocks.length === 0) {
    return prefix.trimEnd()
  }

  const lines: string[] = []
  const continuationIndent = ' '.repeat(prefix.length)
  blocks.forEach((block, blockIndex) => {
    const blockLines = block.text.split('\n')
    if (blockIndex === 0) {
      lines.push(`${prefix}${blockLines[0] ?? ''}`.trimEnd())
      blockLines.slice(1).forEach((line) => {
        lines.push(`${continuationIndent}${line}`.trimEnd())
      })
      return
    }

    if (block.kind !== 'list') {
      lines.push('')
    }
    blockLines.forEach((line) => {
      lines.push(`${continuationIndent}${line}`.trimEnd())
    })
  })

  return lines.join('\n')
}

// ADF nests a task list as a sibling after the item it belongs to.
function renderTaskList(record: JiraAdfRecord, options?: AdfToMarkdownOptions): string {
  return asArray(record.content)
    .map((child) => {
      const item = asRecord(child)
      if (item.type === 'taskList') {
        return renderListItem({ content: [item] }, '  ', options)
      }
      // taskItem holds inline nodes directly, unlike listItem's paragraphs.
      const body =
        item.type === 'taskItem'
          ? { content: [{ type: 'paragraph', content: item.content }] }
          : item
      const rendered = renderListItem(body, '- ', options).slice(1)
      // GFM shows a task marker with no text as literal "[ ]", not a checkbox.
      if (!rendered.trim()) {
        return ''
      }
      const checkbox = asString(asRecord(item.attrs).state) === 'DONE' ? '[x]' : '[ ]'
      // "*" keeps an adjacent "-" bullet list from merging into one loose list.
      return `* ${checkbox}${rendered}`
    })
    .filter(Boolean)
    .join('\n')
}

function renderList(
  record: JiraAdfRecord,
  ordered: boolean,
  options?: AdfToMarkdownOptions
): string {
  const start = ordered ? positiveInteger(asRecord(record.attrs).order, 1) : 1
  return asArray(record.content)
    .map((item, index) => renderListItem(item, ordered ? `${start + index}. ` : '- ', options))
    .join('\n')
}

function renderCodeBlock(record: JiraAdfRecord, options?: AdfToMarkdownOptions): MarkdownBlock {
  const text = renderInline(record.content, options).replace(/\n$/, '')
  return { kind: 'block', text: ['```', text, '```'].join('\n') }
}

// Merged or multi-block cells have no pipe-table form, so the caller falls back to plain blocks.
function renderTable(record: JiraAdfRecord, options?: AdfToMarkdownOptions): string | null {
  const rows: string[][] = []
  for (const rawRow of asArray(record.content)) {
    const cells: string[] = []
    for (const rawCell of asArray(asRecord(rawRow).content)) {
      const cell = asRecord(rawCell)
      const attrs = asRecord(cell.attrs)
      const blocks = asArray(cell.content)
      if (
        positiveInteger(attrs.colspan, 1) !== 1 ||
        positiveInteger(attrs.rowspan, 1) !== 1 ||
        blocks.length !== 1 ||
        asRecord(blocks[0]).type !== 'paragraph'
      ) {
        return null
      }
      cells.push(
        renderInline(asRecord(blocks[0]).content, options)
          .replace(/\|/g, '\\|')
          .replace(/\n/g, '<br>')
      )
    }
    if (cells.length) {
      rows.push(cells)
    }
  }
  if (rows.length === 0) {
    return ''
  }
  const width = Math.max(...rows.map((row) => row.length))
  const line = (row: string[]): string =>
    `| ${Array.from({ length: width }, (_, index) => row[index] ?? '').join(' | ')} |`
  return [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n')
}

function renderBlockquote(record: JiraAdfRecord, options?: AdfToMarkdownOptions): MarkdownBlock {
  const text = joinBlocks(renderBlocks(record.content, options))
  return {
    kind: 'block',
    text: text
      .split('\n')
      .map((line) => `> ${line}`.trimEnd())
      .join('\n')
  }
}

function renderBlock(node: unknown, options?: AdfToMarkdownOptions): MarkdownBlock {
  if (typeof node === 'string') {
    return { kind: 'block', text: node }
  }
  if (Array.isArray(node)) {
    return { kind: 'block', text: joinBlocks(renderBlocks(node, options)) }
  }
  if (!node || typeof node !== 'object') {
    return { kind: 'block', text: '' }
  }

  const record = node as JiraAdfRecord
  const type = asString(record.type)
  if (type === 'doc') {
    return { kind: 'block', text: joinBlocks(renderBlocks(record.content, options)) }
  }
  if (type === 'paragraph') {
    return { kind: 'block', text: renderInline(record.content, options) }
  }
  if (type === 'heading') {
    const prefix = '#'.repeat(headingLevel(asRecord(record.attrs).level))
    return {
      kind: 'block',
      text: `${prefix} ${renderInline(record.content, options).trim()}`.trim()
    }
  }
  if (type === 'bulletList') {
    // Why: Quirky renders Jira bodies as Markdown, so ADF list containers need
    // concrete list markers instead of newline-only flattened text.
    return { kind: 'list', text: renderList(record, false, options) }
  }
  if (type === 'orderedList') {
    return { kind: 'list', text: renderList(record, true, options) }
  }
  if (type === 'listItem') {
    return { kind: 'list', text: renderListItem(record, '- ', options) }
  }
  if (type === 'table') {
    const table = renderTable(record, options)
    if (table !== null) {
      return { kind: 'block', text: table }
    }
  }
  if (type === 'taskList') {
    return { kind: 'list', text: renderTaskList(record, options) }
  }
  if (type === 'expand' || type === 'nestedExpand') {
    const title = asString(asRecord(record.attrs).title).trim()
    const heading = title
      ? renderInline([{ type: 'text', text: title, marks: [{ type: 'strong' }] }], options)
      : ''
    return {
      kind: 'block',
      text: joinBlocks([{ kind: 'block', text: heading }, ...renderBlocks(record.content, options)])
    }
  }
  if (type === 'codeBlock') {
    return renderCodeBlock(record, options)
  }
  if (type === 'blockquote') {
    return renderBlockquote(record, options)
  }
  if (type === 'rule') {
    return { kind: 'block', text: '---' }
  }
  if (type === 'mediaSingle' || type === 'mediaGroup') {
    const mediaMarkdown = joinBlocks(renderBlocks(record.content, options))
    return { kind: 'block', text: mediaMarkdown }
  }
  if (type === 'media' || type === 'mediaInline') {
    return { kind: 'block', text: renderMediaMarkdown(record, options) }
  }

  return {
    kind: 'block',
    text: joinBlocks(renderBlocks(record.content, options)) || renderInline(record, options)
  }
}

export function adfToMarkdownText(value: unknown, options?: AdfToMarkdownOptions): string {
  return renderBlock(value, options)
    .text.replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
