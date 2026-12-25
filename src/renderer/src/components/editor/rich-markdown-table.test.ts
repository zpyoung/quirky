import { Editor } from '@tiptap/core'
import { Table } from '@tiptap/extension-table'
import { afterEach, expect, it, vi } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from './raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import { commitRichMarkdownSerialization } from './rich-markdown-serialization-commit'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { RichMarkdownTable } from './rich-markdown-table'

afterEach(() => vi.restoreAllMocks())

it.each([
  '',
  'prose',
  '| A | B |\n| --- | :---: |\n| a | b |',
  'A | B\n--- | ---\na | b',
  '| A |\nnot a separator\n',
  'one\n\n| A |\n| --- |',
  '| A |\r\n| --- |\r\n',
  '| A |\n| - |',
  '| A |\n| : |',
  `| A |\n| - |\n${'prose\n'.repeat(10_000)}`
])('matches the upstream table detector: %j', (source) => {
  const base = Table.config.markdownTokenizer
  const guarded = RichMarkdownTable.config.markdownTokenizer
  if (
    !base ||
    typeof base === 'function' ||
    typeof base.start !== 'function' ||
    !guarded ||
    typeof guarded === 'function' ||
    typeof guarded.start !== 'function'
  ) {
    throw new Error('Table tokenizer contract changed')
  }
  expect(guarded.start(source)).toBe(base.start(source))
})

it('only passes the first two lines to the upstream detector', () => {
  const base = Table.config.markdownTokenizer
  const guarded = RichMarkdownTable.config.markdownTokenizer
  if (
    !base ||
    typeof base === 'function' ||
    typeof base.start !== 'function' ||
    !guarded ||
    typeof guarded === 'function' ||
    typeof guarded.start !== 'function'
  ) {
    throw new Error('Table tokenizer contract changed')
  }
  const original = base.start
  const start = vi.fn(original)
  base.start = start
  try {
    guarded.start(`first\nsecond\n${'rest\n'.repeat(10_000)}`)
    expect(start).toHaveBeenCalledExactlyOnceWith('first\nsecond')
  } finally {
    base.start = original
  }
})

function openMarkdown(source: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  return new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
}

function canonicalize(source: string): string {
  const editor = openMarkdown(source)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

function saveAfterTyping(source: string, after: string, typed: string): string {
  const editor = openMarkdown(source)
  try {
    const refs = {
      originalSourceRef: { current: source },
      baseCanonicalRef: { current: editor.getMarkdown() },
      lastCommittedMarkdownRef: { current: source }
    }
    let end = -1
    editor.state.doc.descendants((node, pos) => {
      if (end === -1 && node.text?.endsWith(after)) {
        end = pos + node.nodeSize
      }
    })
    if (end === -1) {
      throw new Error(`Missing text: ${after}`)
    }
    editor.view.dispatch(editor.state.tr.insertText(typed, end))
    return commitRichMarkdownSerialization(editor, refs, canonicalize).markdown
  } finally {
    editor.destroy()
  }
}

function cellTexts(source: string): string[][] {
  const editor = openMarkdown(source)
  try {
    const rows: string[][] = []
    editor.state.doc.descendants((node) => {
      if (node.type.name !== 'tableRow') {
        return true
      }
      const cells: string[] = []
      node.forEach((cell) => cells.push(cell.textContent))
      rows.push(cells)
      return false
    })
    return rows
  } finally {
    editor.destroy()
  }
}

it.each([
  ['plain text', '--all', 'first', '--all', ['--all | -a', 'first']],
  ['inline code', '`--all`', 'first', '--all', ['--all | -a', 'first']],
  ['the last cell', '--all', 'first', 'first', ['--all', 'first | -a']]
])('keeps every column after typing a pipe in %s', (_name, option, meaning, after, expected) => {
  const source = `| Option | Meaning |\n|---|---|\n| ${option} | ${meaning} |\n| --out | second |\n`

  const saved = saveAfterTyping(source, after, ' | -a')
  expect(saved).toContain(' \\| -a')
  expect(cellTexts(saved)).toEqual([['Option', 'Meaning'], expected, ['--out', 'second']])

  const savedAgain = saveAfterTyping(saved, ' | -a', 'll')
  expect(cellTexts(savedAgain)).toEqual([
    ['Option', 'Meaning'],
    expected.map((text) => text.replace(' | -a', ' | -all')),
    ['--out', 'second']
  ])
})

it.each(['[[a|b]]', '[[a\\|b]]', '<b a="|">x</b>', '$\\|x\\|$', '`a\\|b`'])(
  'leaves %s unchanged when another cell gains a pipe',
  (cell) => {
    const saved = saveAfterTyping(`| A | B |\n|---|---|\n| ${cell} | last |\n`, 'last', ' | c')

    expect(saved).toContain(`| ${cell} | last \\| c |`)
  }
)
