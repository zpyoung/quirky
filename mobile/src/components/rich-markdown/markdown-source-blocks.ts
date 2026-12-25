import {
  restoreEol,
  toLf,
  type MarkdownLineEnding
} from '../../../../src/shared/markdown-line-endings'
import { blockMarkdown } from './html-block-markdown'
import type { MarkdownLineSpan } from './markdown-to-html'

type SourceBlock = {
  index: number
  /** What the file holds between the previous block and this one. */
  separator: string
  source: string
  /** What the writer makes of the block before any edit, so any difference is an edit. */
  serialized: string
}

/** The loaded file, keyed by the elements it was rendered into, so untouched blocks save as they were. */
export type MarkdownSource = {
  head: string
  tail: string
  eol: MarkdownLineEnding
  blocks: WeakMap<Node, SourceBlock>
}

export function emptyMarkdownSource(): MarkdownSource {
  return { head: '', tail: '', eol: '\n', blocks: new WeakMap() }
}

export function recordMarkdownSource(
  editor: Element,
  markdown: string,
  spans: MarkdownLineSpan[],
  eol: MarkdownLineEnding
): MarkdownSource {
  // A byte order mark belongs to the file, so an edit to its first block must not drop it.
  const lineStarts = [markdown.startsWith('\uFEFF') ? 1 : 0]
  const lineEnds: number[] = []
  for (const match of markdown.matchAll(/\r\n?|\n/g)) {
    lineEnds.push(match.index)
    lineStarts.push(match.index + match[0].length)
  }
  lineEnds.push(markdown.length)
  const blocks = new WeakMap<Node, SourceBlock>()
  let head = ''
  let cursor = 0
  spans.forEach((span, index) => {
    const element = editor.children[index]
    if (!element) {
      return
    }
    const start = lineStarts[span.start] ?? markdown.length
    const end = lineEnds[span.end - 1] ?? markdown.length
    const separator = markdown.slice(cursor, start)
    if (index === 0) {
      head = separator
    }
    const source = markdown.slice(start, end)
    blocks.set(element, { index, separator, source, serialized: blockMarkdown(element) })
    cursor = end
  })
  return { head, tail: markdown.slice(cursor), eol, blocks }
}

function tagOf(node: Node): string {
  return node instanceof Element ? node.tagName.toLowerCase() : ''
}

function endsInList(node: Node): boolean {
  const tag = tagOf(node)
  return (
    /^[uo]l$/.test(tag) ||
    (/^(p|div)$/.test(tag) && node instanceof Element && node.querySelector('ul, ol') !== null)
  )
}

// A paragraph keeps the indentation of its later lines in the document; the writer trims only its first.
function indentedMarkdown(node: Node, markdown: string, indentation: string): string {
  return tagOf(node) === 'p'
    ? indentation + markdown
    : markdown.replace(/^(?=.)/gm, () => indentation)
}

type PlacedBlock = {
  node: Node
  /** Absent for a new block, and for one that no longer means the same where it now stands. */
  block: SourceBlock | undefined
  untouched: boolean
  text: string
}

// Four columns mean text inside a list and code outside one, so an edit around a block can change its meaning.
function placeBlock(
  node: Node,
  serialized: string,
  loaded: SourceBlock | undefined,
  context: { follows: boolean; listOpen: boolean; eol: MarkdownLineEnding }
): PlacedBlock {
  const isCode = tagOf(node) === 'pre'
  const isDeep = loaded !== undefined && /^(?: {4}| {0,3}\t)/.test(loaded.source)
  const displaced = isDeep && (isCode ? context.listOpen : !context.listOpen && !context.follows)
  const block = displaced ? undefined : loaded
  if (block?.serialized === serialized) {
    return { node, block, untouched: true, text: block.source }
  }
  const indentation = isDeep && isCode ? '' : (block?.source.match(/^[ \t]*/)?.[0] ?? '')
  const text = restoreEol(toLf(indentedMarkdown(node, serialized, indentation)), context.eol)
  return { node, block, untouched: false, text }
}

// With no blank line between them, an edited paragraph could join the paragraph or table above it.
function couldJoin(previous: PlacedBlock, placed: PlacedBlock): boolean {
  return (
    !(placed.untouched && previous.untouched) &&
    tagOf(placed.node) === 'p' &&
    /^(p|table)$/.test(tagOf(previous.node)) &&
    toLf(placed.block?.separator ?? '') === '\n'
  )
}

/** The surface as Markdown: the file's own text for untouched blocks, the writer's for the rest. */
export function surfaceMarkdown(editor: Element, source: MarkdownSource): string {
  let markdown = source.head
  let previous: PlacedBlock | undefined
  let listOpen = false
  for (const node of Array.from(editor.childNodes)) {
    const serialized = blockMarkdown(node)
    const loaded = source.blocks.get(node)
    if (loaded?.serialized !== serialized && !serialized.trim()) {
      continue
    }
    const nextIndex = previous ? previous.block && previous.block.index + 1 : 0
    const follows = loaded !== undefined && loaded.index === nextIndex
    const placed = placeBlock(node, serialized, loaded, { follows, listOpen, eol: source.eol })
    if (previous) {
      markdown +=
        placed.block && follows && !couldJoin(previous, placed)
          ? placed.block.separator
          : source.eol.repeat(2)
    }
    markdown += placed.text
    listOpen = endsInList(node) || (listOpen && /^[ \t]/.test(placed.text))
    previous = placed
  }
  return (previous?.untouched ? markdown : markdown.trimEnd()) + source.tail
}
