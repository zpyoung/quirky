// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from './raw-markdown-html'
import { normalizeEmptyListItems } from './rich-markdown-normalize'
import { registerRichMarkdownBlockSource } from './rich-markdown-block-source'
import { commitRichMarkdownSerialization } from './rich-markdown-serialization-commit'

function openMarkdown(source: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  normalizeEmptyListItems(editor)
  registerRichMarkdownBlockSource(editor, codec, false)
  return editor
}

function roundTrip(source: string): string {
  const editor = openMarkdown(source)
  try {
    return editor.getMarkdown()
  } finally {
    editor.destroy()
  }
}

function markedText(editor: Editor, mark: string): string[] {
  const text: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.isText && node.marks.some((item) => item.type.name === mark)) {
      text.push(node.text ?? '')
    }
  })
  return text
}

describe('tight bullet task continuations', () => {
  it('keeps a formatted continuation editable through save and reopen', () => {
    const source = '- Parent\n  - [ ] First\n    **bold** continuation\n  - [x] Done'
    const mark = 'bold'
    const text = 'bold'
    const editor = openMarkdown(source)
    try {
      editor.state.doc.check()
      expect(markedText(editor, mark)).toEqual([text])
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      let end = -1
      editor.state.doc.descendants((node, position) => {
        if (node.isText && node.text?.includes('continuation')) {
          end = position + node.nodeSize
        }
      })
      expect(end).toBeGreaterThan(0)
      editor.view.dispatch(editor.state.tr.insertText('!', end))
      const saved = commitRichMarkdownSerialization(editor, refs, roundTrip)
      const reopened = openMarkdown(saved.markdown)
      try {
        reopened.state.doc.check()
        expect(markedText(reopened, mark)).toEqual([text])
        expect(reopened.state.doc.textContent).toBe(`ParentFirst${text} continuation!Done`)
        let found = false
        reopened.state.doc.descendants((node) => {
          if (node.type.name === 'taskItem' && node.firstChild?.textContent === 'First') {
            found = true
            expect(node.childCount).toBe(2)
            expect(node.child(1).type.name).toBe('paragraph')
          }
          if (node.type.name === 'taskItem' && node.firstChild?.textContent === 'Done') {
            expect(node.attrs.checked).toBe(true)
          }
        })
        expect(found).toBe(true)
      } finally {
        reopened.destroy()
      }
    } finally {
      editor.destroy()
    }
  })

  it.each([
    '> - Parent\n>   - [ ] First\n>     continuation',
    '- Parent\n  - Nested\n    - [ ] First\n      continuation',
    '- Parent\n  - [ ] First\n\n    continuation'
  ])('wraps the continuation as a block in %s', (source) => {
    const editor = openMarkdown(source)
    try {
      editor.state.doc.check()
      let found = false
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'taskItem') {
          found = true
          expect(node.childCount).toBe(2)
          expect(node.child(1).type.name).toBe('paragraph')
          expect(node.child(1).textContent).toBe('continuation')
        }
      })
      expect(found).toBe(true)
    } finally {
      editor.destroy()
    }
  })

  it('keeps a fenced continuation as code', () => {
    const editor = openMarkdown('- Parent\n  - [ ] First\n    ```ts\n    const value = 1\n    ```')
    try {
      editor.state.doc.check()
      let found = false
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'taskItem') {
          found = true
          expect(node.child(1).type.name).toBe('codeBlock')
          expect(node.child(1).textContent).toBe('const value = 1')
        }
      })
      expect(found).toBe(true)
    } finally {
      editor.destroy()
    }
  })
})

describe('tab-indented task children', () => {
  it.each([
    [
      'two levels',
      '- [ ] A\n\t- [ ] B\n\t\t- [x] C\n\t- [ ] D',
      '- [ ] A\n  - [ ] B\n    - [x] C\n  - [ ] D'
    ],
    [
      'tabs mixed with spaces',
      '- [ ] A\n\t- [ ] B\n\t\t- [ ] C\n        - [x] D\n    - [ ] E',
      '- [ ] A\n  - [ ] B\n    - [ ] C\n    - [x] D\n  - [ ] E'
    ],
    ['a bullet', '- [ ] A\n\t- note', '- [ ] A\n  - note'],
    ['numbered items', '- [ ] A\n\t1. call\n\t2. pay', '- [ ] A\n  1. call\n  2. pay'],
    [
      'a task and a fence under a numbered item',
      '- [ ] A\n\t1. call\n\t\t- [ ] B\n\t\t```make\n\t\tall:\n\t\t\techo hi\n\t\t```\n\t2. pay',
      '- [ ] A\n  1. call\n     - [ ] B\n     ```make\n     all:\n     \techo hi\n     ```\n  2. pay'
    ],
    ['a note after a blank line', '- [ ] A\n\n\tSecond', '- [ ] A\n\n  Second'],
    [
      'a nested fence with tabs in its code',
      '- [ ] A\n\t- [ ] B\n\t\t```make\n\t\tall:\n\t\t\techo hi\n\t\t```\n\t\t- [x] C',
      '- [ ] A\n  - [ ] B\n    ```make\n    all:\n    \techo hi\n    ```\n    - [x] C'
    ]
  ])('keeps %s', (_name, source, expected) => {
    expect(roundTrip(source)).toBe(expected)
  })

  it('saves untouched sub-tasks intact when a task is added at the end', () => {
    const source =
      '# Shopping\n\n- [ ] Buy milk\n\t- [ ] Whole milk\n\t- [x] Oat milk\n- [ ] Bake bread\n'
    const editor = openMarkdown(source)
    try {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      let end = -1
      editor.state.doc.descendants((node, position) => {
        if (node.isText && node.text === 'Bake bread') {
          end = position + node.nodeSize
        }
      })
      expect(end).toBeGreaterThan(0)
      editor.commands.setTextSelection(end)
      expect(editor.commands.splitListItem('taskItem')).toBe(true)
      editor.view.dispatch(editor.state.tr.insertText('New step'))
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        '# Shopping\n\n- [ ] Buy milk\n  - [ ] Whole milk\n  - [x] Oat milk\n- [ ] Bake bread\n- [ ] New step'
      )
    } finally {
      editor.destroy()
    }
  })
})
