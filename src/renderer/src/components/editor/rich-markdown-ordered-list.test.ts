// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { encodeRawMarkdownHtmlForRichEditor } from './raw-markdown-html'
import { registerRichMarkdownBlockSource } from './rich-markdown-block-source'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import { normalizeSoftBreaks } from './rich-markdown-normalize'
import { commitRichMarkdownSerialization } from './rich-markdown-serialization-commit'
import { createRichMarkdownEditorCodec } from './rich-markdown-source-transport'

function openMarkdown(source: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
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

function orderedListCount(editor: Editor): number {
  return JSON.stringify(editor.getJSON()).match(/"type":"orderedList"/g)?.length ?? 0
}

function insertAfterText(editor: Editor, text: string, addition: string): void {
  let end = -1
  editor.state.doc.descendants((node, position) => {
    const offset = node.isText ? (node.text ?? '').indexOf(text) : -1
    if (offset !== -1) {
      end = position + offset + text.length
    }
  })
  expect(end).toBeGreaterThan(0)
  editor.view.dispatch(editor.state.tr.insertText(addition, end))
}

function codeBlockTexts(editor: Editor): string[] {
  const texts: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'codeBlock') {
      texts.push(node.textContent)
    }
  })
  return texts
}

describe('rich markdown ordered list markers', () => {
  it.each([
    'Mr. Smith came back.\n\nDr. Jones looked at him.\n\nSt. Louis was a long way off.',
    'A. Smith wrote back.\n\nOK. That works.\n\niv. is not a list here.\n\nI. said so.',
    '> a. first\n> continued'
  ])('keeps %j as prose when opened and saved', (source) => {
    const editor = openMarkdown(source)
    try {
      expect(orderedListCount(editor)).toBe(0)
      expect(editor.getMarkdown()).toBe(source)
    } finally {
      editor.destroy()
    }
  })

  it.each([
    ['1. one\n2. two\n\nDr. Smith said.', 1],
    ['1. one\nDr. Smith said.', 1],
    ['3. three\n4. four', 1],
    ['1. parent\n   1. child\n   2. child two\n2. sibling', 2],
    ['1. [ ] task\n2. [x] done', 1],
    ['1. a\n   - b\n     1. c\n   - d\n2. e', 2],
    ['1. a\n   1. b\n   - c', 2],
    ['1. run\n   ```md\n   1. first\n     detail\n   ```\n2. next', 1],
    ['1. a\n   - [ ] b\n   ```md\n   - [ ] c\n    d\n   ```', 1]
  ] as const)('round-trips numeric list %j unchanged', (source, lists) => {
    const editor = openMarkdown(source)
    try {
      expect(orderedListCount(editor)).toBe(lists)
      expect(editor.getMarkdown()).toBe(source)
    } finally {
      editor.destroy()
    }
  })

  it.each([
    '1. Open settings\n   <img width="600" alt="Image" src="https://example.com/a.png" />\n2. Click save',
    '1. Open settings\n<img src="https://example.com/a.png">\n2. Click save',
    '1. Open settings\n   <br>\n   more text\n2. Click save',
    '10. Open settings\n    <!-- note -->\n11. Click save',
    '1. Open settings\n   <details>\n   <summary>More</summary>\n   Body\n   </details>\n2. Click save',
    '- Parent\n  1. Open settings\n     <img src="https://example.com/a.png">\n  2. Click save',
    '1. Parent\n   1. Open settings\n      <br>\n   2. Click save'
  ])('saves HTML directly under a numbered step unchanged: %j', (source) => {
    const editor = openMarkdown(source)
    try {
      expect(editor.getMarkdown()).toBe(source)
      // The GitHub composer also splits soft breaks when it loads a body.
      normalizeSoftBreaks(editor)
      expect(editor.getMarkdown()).toBe(source)
    } finally {
      editor.destroy()
    }
  })

  it.each([
    [
      '1. Parent\n\t1. Open settings\n\t\t<br>\n\t\tmore text\n\t2. Click save',
      '1. Parent\n   1. Open settings\n      <br>\n      more text\n   2. Click save'
    ],
    [
      '1. Parent\n   1. Open settings\n   <details>\n   <summary>More</summary>\n   </details>\n2. Click save',
      '1. Parent\n   1. Open settings\n   <details>\n   <summary>More</summary>\n   </details>\n2. Click save'
    ],
    [
      '1. Parent\n   - Pick\n     1. Open settings\n        <br>\n        more text\n   - Save',
      '1. Parent\n   - Pick\n     1. Open settings\n        <br>\n        more text\n   - Save'
    ],
    [
      '1. Open settings\n   <br>\n   ```html\n   <details>\n   ```\n   - [ ] Pick\n2. Click save',
      '1. Open settings\n   <br>\n   ```html\n   <details>\n   ```\n   - [ ] Pick\n2. Click save'
    ],
    [
      '1. Open settings\n   ```html\n<details>\n</details>\n   ```\n2. Click save',
      '1. Open settings\n   ```html\n   <details>\n   </details>\n   ```\n2. Click save'
    ]
  ])('keeps the HTML in %j with its step when saved and reopened', (source, saved) => {
    const first = openMarkdown(source)
    const reopened = openMarkdown(saved)
    try {
      expect(first.getMarkdown()).toBe(saved)
      expect(reopened.getMarkdown()).toBe(saved)
      expect(reopened.getJSON()).toEqual(first.getJSON())
    } finally {
      first.destroy()
      reopened.destroy()
    }
  })

  it('keeps a toggle directly below a numbered step editable', () => {
    const editor = openMarkdown(
      '1. Open settings\n<details>\n<summary>More</summary>\nBody\n</details>'
    )
    try {
      expect(editor.getMarkdown()).toBe(
        '1. Open settings\n\n<details class="quirky-details">\n<summary>More</summary>\n\nBody\n\n</details>'
      )
    } finally {
      editor.destroy()
    }
  })

  it.each([
    ['10. a\n   - b\n     1. c\n   - d', '10. a\n    - b\n      1. c\n    - d'],
    ['10. a\n   ```\n   1. code\n   ```', '10. a\n    ```\n    1. code\n    ```'],
    ['1. a\n\t- b\n\t\t1. c\n\t- d', '1. a\n   - b\n     1. c\n   - d'],
    ['1. a\n    - [ ] b\n    1. c', '1. a\n   - [ ] b\n   1. c'],
    ['1. a\n  1. b\n2. c', '1. a\n   1. b\n2. c'],
    [' 9. nine\n10. ten', '9. nine\n10. ten'],
    ['1. a\n\n     b\n   - [ ] c\n\n     d', '1. a\n\n   b\n   - [ ] c\n   \n     d']
  ])('keeps every line of %j under its own parent', (source, canonical) => {
    expect(roundTrip(source)).toBe(canonical)
  })

  it.each([
    ['a paragraph', 'Use staging', '   \n     Use staging'],
    ['a paragraph after a blank line', '\n\t\tUse staging', '   \n     Use staging'],
    ['a checkbox', '- [ ] Use staging', '     - [ ] Use staging'],
    ['bullets', '- Use staging\n\t\t- Use prod', '     - Use staging\n     - Use prod'],
    ['a numbered list', '1. Use staging\n\t\t2. Use prod', '     1. Use staging\n     2. Use prod'],
    [
      'a fence with tabs in its code',
      '```make\n\t\tall:\n\t\t\tnpm i\n\t\t```',
      '     ```make\n     all:\n     \tnpm i\n     ```'
    ]
  ])('keeps %s nested under a tab-indented task', (_name, nested, canonical) => {
    for (const [first, second, indent] of [
      ['1.', '2.', ''],
      ['10.', '11.', ' ']
    ]) {
      const source = `${first} Prepare\n\t- [ ] Pick a host\n\t\t${nested}\n\t- [ ] Log in\n${second} Deploy`
      const nestedLines = canonical.replace(/^/gm, indent)
      expect(roundTrip(source)).toBe(
        `${first} Prepare\n${indent}   - [ ] Pick a host\n${nestedLines}\n${indent}   - [ ] Log in\n${second} Deploy`
      )
    }
  })

  it('keeps tabs in indented code under a numbered item', () => {
    expect(roundTrip('1. run\n\n       all:\n       \tnpm i')).toBe(
      '1. run\n   ```\n   all:\n   \tnpm i\n   ```'
    )
  })

  it('adds only the new sub-step when Enter splits a step nested in a bullet', () => {
    const source =
      '1. Prepare\n   - Pick a host\n     1. Ping it\n     2. Log in\n   - Pick a user\n2. Deploy'
    const editor = openMarkdown(source)
    try {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      let end = -1
      editor.state.doc.descendants((node, position) => {
        if (node.isText && node.text === 'Log in') {
          end = position + node.nodeSize
        }
      })
      expect(end).toBeGreaterThan(0)
      editor.commands.setTextSelection(end)
      expect(editor.commands.splitListItem('listItem')).toBe(true)
      editor.view.dispatch(editor.state.tr.insertText('new item'))
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(
        source.replace('2. Log in', '2. Log in\n     3. new item')
      )
    } finally {
      editor.destroy()
    }
  })

  it('saves a lettered list pasted as HTML with numeric markers', () => {
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
      content: '<ol type="a" start="2"><li><p>x</p></li><li><p>y</p></li></ol>'
    })
    try {
      expect(editor.getMarkdown()).toBe('2. x\n3. y')
    } finally {
      editor.destroy()
    }
  })
})

describe('code blocks inside ordered list items', () => {
  it.each([
    ['1.', '2.', '   '],
    ['10.', '11.', '    ']
  ])('adds only the new line each time code under %s is edited', (marker, nextMarker, indent) => {
    const fileWith = (code: string[]): string =>
      [
        `${marker} Create the script:`,
        '',
        ...['```python', ...code, '```'].map((line) => indent + line),
        '',
        `${nextMarker} Run it.`,
        ''
      ].join('\n')
    const code = ['import os', 'if os.name:', '  print("hi")']
    let source = fileWith(code)

    for (const added of ['import sys', 'import re']) {
      const editor = openMarkdown(source)
      try {
        const refs = {
          originalSourceRef: { current: source },
          baseCanonicalRef: { current: editor.getMarkdown() },
          lastCommittedMarkdownRef: { current: source }
        }
        insertAfterText(editor, 'import os', `\n${added}`)
        code.splice(1, 0, added)
        source = commitRichMarkdownSerialization(editor, refs, roundTrip).markdown
        expect(source).toBe(fileWith(code))
      } finally {
        editor.destroy()
      }
    }
  })

  it.each([
    ['indented less than the item text', '1. a\n  ```py\n  if x:\n    y\n  ```'],
    ['indented past the item text', '1. a\n\n      ```py\n      if x:\n        y\n      ```'],
    ['indented less than the block above it', '1. a\n     - b\n   ```py\n   if x:\n     y\n   ```'],
    ['followed by an unindented line', '1. a\n   ```py\n   if x:\n     y\n   ```\nmore']
  ])('reads the code of a fence %s', (_, source) => {
    const editor = openMarkdown(source)
    try {
      expect(codeBlockTexts(editor)).toEqual(['if x:\n  y'])
    } finally {
      editor.destroy()
    }
  })

  it.each([
    ['eight spaces', ['        git clone <url>'], [' git clone <url>']],
    ['seven spaces', ['       List<String> a'], ['List<String> a']],
    ['two tabs', ['\t\t<b>bold</b>', '\t\t\t<i>x</i>'], [' <b>bold</b>', ' \t<i>x</i>']],
    [
      'a tag split over lines',
      ['        <Button', '          size="sm">', '        <url> x'],
      [' <Button', '   size="sm">', ' <url> x']
    ],
    [
      'a shell test',
      ['        if [[ -n $1 ]]; then open <url>; fi'],
      [' if [[ -n $1 ]]; then open <url>; fi']
    ]
  ])('keeps markup in code indented by %s when the next step is edited', (_, lines, code) => {
    const source = `1. Clone it:\n\n${lines.join('\n')}\n\n2. Build it`
    const fence = ['```', ...code, '```'].map((line) => `   ${line}`).join('\n')
    const saved = `1. Clone it:\n${fence}\n2. Build it`
    const editor = openMarkdown(source)
    const reopened = openMarkdown(saved)
    try {
      expect(codeBlockTexts(editor)).toEqual([code.join('\n')])
      expect(editor.getMarkdown()).toBe(saved)
      expect(reopened.getMarkdown()).toBe(saved)
      expect(reopened.getJSON()).toEqual(editor.getJSON())
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: saved },
        lastCommittedMarkdownRef: { current: source }
      }
      insertAfterText(editor, 'Build it', '!')
      expect(commitRichMarkdownSerialization(editor, refs, roundTrip).markdown).toBe(`${source}!`)
    } finally {
      editor.destroy()
      reopened.destroy()
    }
  })

  it('keeps markup in code indented under a bullet', () => {
    const editor = openMarkdown('- Clone it:\n\n      git clone <url>\n\n- Build it')
    try {
      expect(codeBlockTexts(editor)).toEqual(['git clone <url>'])
      expect(editor.getMarkdown()).not.toContain('QUIRKY_RICH_MD:')
    } finally {
      editor.destroy()
    }
  })
})
