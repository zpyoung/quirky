// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { quietRichMarkdownEditorHost } from './rich-markdown-editor-host.test-support'
import { createRichMarkdownEditorDocument } from './create-rich-markdown-editor-document'
import { RICH_MARKDOWN_EDITOR_MARKUP } from './document-markup'
import type { MobileRichMarkdownEditorMessage } from '../mobile-rich-markdown-editor-contract'
import type { RichMarkdownEditorDocument } from './document-host-seams'

// A change carries its content's generation, so the host can drop replies from before a replace.
const started: RichMarkdownEditorDocument[] = []

function editorDocument() {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const posted: MobileRichMarkdownEditorMessage[] = []
  const cleared: (number | null)[] = []
  const document_ = createRichMarkdownEditorDocument(
    quietRichMarkdownEditorHost({
      postToHost: (message) => posted.push(message),
      keyboardInsetSource: () => null,
      clearTimer: (handle) => cleared.push(handle)
    })
  )
  started.push(document_)
  posted.length = 0
  return {
    handle: document_.send,
    posted,
    cleared,
    editor: document.getElementById('editor')!,
    type: () => document.getElementById('editor')!.dispatchEvent(new Event('input'))
  }
}

afterEach(() => {
  while (started.length > 0) {
    started.pop()!.stop()
  }
  document.body.innerHTML = ''
})

describe('the editor document content', () => {
  it('carries the generation it was set under into every change', () => {
    const editor = editorDocument()
    editor.handle.setMarkdown('first', 4)
    editor.type()
    editor.handle.setMarkdown('second', 5)
    editor.type()
    expect(editor.posted).toEqual([
      { type: 'change', markdown: 'first', generation: 4 },
      { type: 'change', markdown: 'second', generation: 5 }
    ])
  })

  it.each(['\n', '\r\n'])('retains the final newline (%j) when editing a note', (newline) => {
    const editor = editorDocument()
    editor.handle.setMarkdown(`before${newline}`, 7)
    editor.editor.textContent = 'after'
    editor.type()
    expect(editor.posted).toEqual([{ type: 'change', markdown: `after${newline}`, generation: 7 }])
  })

  it.each([
    [
      'nested hooks',
      '---\nname: x\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      command: y\n---\n'
    ],
    ['a nested tags list', '---\nmetadata:\n  tags:\n    - a\n    - b\n---\n\n\n'],
    ['a block scalar with bullets', '---\ndescription: |\n  Use when:\n  - one\n  - two\n---\n\n'],
    ['TOML', '+++\n[params]\n  tags = ["a"]\n+++\n\n'],
    ['CRLF', '---\r\nmetadata:\r\n  tags:\r\n    - a\r\n---\r\n\r\n']
  ])('keeps front matter unchanged when the body is edited: %s', (_name, header) => {
    const newline = header.includes('\r\n') ? '\r\n' : '\n'
    const editor = editorDocument()
    editor.handle.setMarkdown(`${header}# Title${newline}${newline}before${newline}`, 3)
    editor.editor.querySelector('p')!.textContent = 'after'
    editor.type()
    expect(editor.posted).toEqual([
      {
        type: 'change',
        markdown: `${header}# Title${newline}${newline}after${newline}`,
        generation: 3
      }
    ])
  })

  it('keeps a document that is only front matter, and takes a body typed under it', () => {
    const editor = editorDocument()
    editor.handle.setMarkdown('---\nname: x\n---\n', 1)
    editor.type()
    editor.editor.innerHTML = '<p>body</p>'
    editor.type()
    expect(editor.posted).toEqual([
      { type: 'change', markdown: '---\nname: x\n---\n', generation: 1 },
      { type: 'change', markdown: '---\nname: x\n---\nbody\n', generation: 1 }
    ])
  })

  it.each([
    ['LF', '---\nname: x\n---\n\n* one\n  two\n\n\ntext\n\n'],
    ['mixed line endings', '---\r\nname: x\r\n---\r\n\r\n* one\r\n  two\n\r\ntext\n'],
    ['LF front matter over a CRLF body', '---\nname: x\n---\n* one\r\n  two\r\n'],
    ['a byte order mark', '\uFEFF---\nname: x\n---\n# Title\n'],
    ['a byte order mark and no front matter', '\uFEFF# Title\n\ntext\n'],
    ['TOML', '+++\r\nname = "x"\r\n+++\r\n\r\n1) one\r\n'],
    ['only front matter, with no final newline', '---\nname: x\n---'],
    ['only front matter and blank lines', '---\r\nname: x\r\n---\r\n\r\n  \r\n'],
    ['a body of spaces', '---\nname: x\n---\n\n  '],
    ['an indented first line', '---\nname: x\n---\n\n    code\n\ntext']
  ])('saves an unedited document byte for byte: %s', (_name, markdown) => {
    const editor = editorDocument()
    editor.handle.setMarkdown(markdown, 1)
    editor.type()
    editor.type()
    expect(editor.posted).toEqual([
      { type: 'change', markdown, generation: 1 },
      { type: 'change', markdown, generation: 1 }
    ])
  })

  it('changes only the edited block under CRLF front matter, stray LFs included', () => {
    const header = '---\r\ntags:\r\n  - a\r\n---\r\n\r\n'
    const list = '* wrapped item\r\n  goes on here\n* next item'
    const steps = '1) step\r\n   goes on too\r\n2) last\r\n'
    const editor = editorDocument()
    editor.handle.setMarkdown(
      `${header}${list}\r\n\r\n\r\nMiddle _text_\r\nsecond line\r\n\r\n${steps}`,
      1
    )
    editor.editor.children[1]!.innerHTML = 'Edited<br />second line'
    editor.type()
    editor.editor.querySelectorAll('li p')[1]!.textContent = 'edited item'
    editor.type()
    const saved = (listSource: string) =>
      `${header}${listSource}\r\n\r\n\r\nEdited\r\nsecond line\r\n\r\n${steps}`
    expect(editor.posted).toEqual([
      { type: 'change', markdown: saved(list), generation: 1 },
      {
        type: 'change',
        markdown: saved('- wrapped item\r\n  goes on here\r\n- edited item'),
        generation: 1
      }
    ])
  })

  it.each([
    ['---\r\nname: x\r\n---\r\n\r\n', '', '\r\n'],
    ['---\r\nname: x\r\n---\r\n\r\n', 'before', ''],
    ['---\nname: x\n---\n\n', 'before\r\n\r\nmore\r\n', '\r\n']
  ])('keeps %j above a body emptied and typed again', (header, body, finalNewline) => {
    const editor = editorDocument()
    editor.handle.setMarkdown(header + body, 1)
    editor.editor.innerHTML = '<p>one</p><p>two</p>'
    editor.type()
    editor.editor.innerHTML = '<p><br></p>'
    editor.type()
    editor.editor.innerHTML = '<p>three</p>'
    editor.type()
    const saved = editor.posted.map((message) => 'markdown' in message && message.markdown)
    expect(saved[0]).toBe(`${header}one\r\n\r\ntwo${finalNewline}`)
    expect(saved[1]).toBe(header)
    expect(saved[2]).toBe(`${header}three${finalNewline}`)
  })

  it('keeps the byte order mark when the first block is edited', () => {
    const editor = editorDocument()
    editor.handle.setMarkdown('\uFEFFbefore\r\n\r\n* next\r\n', 1)
    editor.editor.querySelector('p')!.textContent = 'after'
    editor.type()
    expect(editor.posted).toEqual([
      { type: 'change', markdown: '\uFEFFafter\r\n\r\n* next\r\n', generation: 1 }
    ])
  })

  it('drops an unposted edit with the document it was made in', () => {
    const editor = editorDocument()
    editor.handle.setMarkdown('---\r\nname: x\r\n---\r\n\r\n* one\r\n', 1)
    editor.editor.innerHTML = '<p>edited</p>'
    const next = '+++\nname = "y"\n+++\n* two\n  wrapped\n'
    editor.handle.setMarkdown(next, 2)
    editor.type()
    expect(editor.posted).toEqual([{ type: 'change', markdown: next, generation: 2 }])
  })

  it('shows front matter outside the editable surface and drops it with its document', () => {
    const editor = editorDocument()
    editor.handle.setMarkdown('---\nname: x\n---\nfirst', 1)
    const shown = () =>
      Array.from(document.querySelectorAll('.front-matter'), (block) => block.textContent)
    expect(shown()).toEqual(['name: x'])
    expect(editor.editor.textContent).toBe('first')

    editor.handle.setMarkdown('---\nname: y\n---\nsecond', 2)
    expect(shown()).toEqual(['name: y'])

    editor.handle.setMarkdown('third', 3)
    editor.type()
    expect(shown()).toEqual([])
    expect(editor.posted).toEqual([{ type: 'change', markdown: 'third', generation: 3 }])
  })

  it('reads a generation that is not a number as zero', () => {
    const editor = editorDocument()
    editor.handle.setMarkdown('body', Number.NaN)
    editor.type()
    expect(editor.posted).toEqual([{ type: 'change', markdown: 'body', generation: 0 }])
  })

  it('posts the change on the spot, with no timer between the edit and the host', () => {
    // There is no debounce, and the pending handle is cleared before every replacement so that
    // adding one later cannot leak a change from the content it has already replaced.
    const editor = editorDocument()
    vi.useFakeTimers()
    try {
      editor.handle.setMarkdown('body', 1)
      editor.type()
      expect(editor.posted).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
    expect(editor.cleared).toEqual([null, null])
  })

  it('says nothing while it is rewriting itself', () => {
    // `setMarkdown` replaces the markup, which a live browser reports as input; a change posted
    // from it would send the host back the content the host just set.
    const editor = editorDocument()
    editor.handle.setMarkdown('# Title', 2)
    expect(editor.posted).toEqual([])
    expect(editor.editor.innerHTML).toBe('<h1>Title</h1>')
  })

  it('stops reporting, and disables every checkbox, once it is read-only', () => {
    const editor = editorDocument()
    editor.handle.setMarkdown('- [ ] Open\n- [x] Done', 1)
    editor.handle.setEditable(false)
    expect(editor.editor.getAttribute('contenteditable')).toBe('false')
    expect(
      Array.from(editor.editor.querySelectorAll('input')).map((input) => input.disabled)
    ).toEqual([true, true])
    editor.type()
    expect(editor.posted).toEqual([])

    editor.handle.setEditable(true)
    expect(
      Array.from(editor.editor.querySelectorAll('input')).map((input) => input.disabled)
    ).toEqual([false, false])
    editor.type()
    expect(editor.posted).toEqual([
      { type: 'change', markdown: '- [ ] Open\n- [x] Done', generation: 1 }
    ])
  })

  it('writes a ticked checkbox back into the markup the next serialization reads', () => {
    const editor = editorDocument()
    editor.handle.setMarkdown('- [ ] Open', 1)
    const checkbox = editor.editor.querySelector('input')!
    checkbox.checked = true
    checkbox.dispatchEvent(new Event('change', { bubbles: true }))
    expect(editor.editor.querySelector('li')!.getAttribute('data-checked')).toBe('true')
    expect(editor.posted).toEqual([{ type: 'change', markdown: '- [x] Open', generation: 1 }])
  })

  it('reports one change for a checkbox tap, not one per event the tap raises', () => {
    // One tap raises click, input and change, and all three bubble to `#editor`: the recorded
    // sequence is the precondition, so a count of one cannot pass by the events going missing.
    const editor = editorDocument()
    editor.handle.setMarkdown('- [ ] Open', 1)
    const reached: string[] = []
    for (const name of ['click', 'input', 'change']) {
      editor.editor.addEventListener(name, (event) => reached.push(event.type))
    }
    editor.editor.querySelector('input')!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(reached).toEqual(['click', 'input', 'change'])
    expect(editor.editor.querySelector('li')!.getAttribute('data-checked')).toBe('true')
    expect(editor.posted).toEqual([{ type: 'change', markdown: '- [x] Open', generation: 1 }])
  })

  it('reports one change for inline code over a selection, not one per emitting step', async () => {
    // The wrap helper emitted and `runCommand` emits after every command: two identical changes.
    const editor = editorDocument()
    editor.handle.setMarkdown('one two', 1)
    const text = editor.editor.querySelector('p')!.firstChild!
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, 3)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    await editor.handle.runCommand('inlineCode')
    expect(editor.editor.innerHTML).toBe('<p><code>one</code> two</p>')
    expect(editor.posted).toEqual([{ type: 'change', markdown: '`one` two', generation: 1 }])
  })
})
