// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { quietRichMarkdownEditorHost } from './rich-markdown-editor-host.test-support'
import { createRichMarkdownEditorScope } from './document-scope'
import { listMarkdown } from './html-list-markdown'
import { markdownToHtml } from './markdown-to-html'
import { RICH_MARKDOWN_EDITOR_MARKUP } from './document-markup'
import { currentMarkdown, setMarkdown } from './editor-content'
import { startEditorSurface } from './editor-surface'

/** Renders into a real surface; the serializer reads DOM a shaped stand-in could not fake. */
function surface(markdown: string, options: { editable?: boolean } = {}) {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const scope = createRichMarkdownEditorScope(quietRichMarkdownEditorHost())
  scope.editable = options.editable ?? true
  startEditorSurface(scope)
  const editor = document.getElementById('editor')!
  editor.innerHTML = markdownToHtml(scope, markdown)
  return { scope, editor, html: editor.innerHTML }
}

// Built through the paragraph's innerHTML because the parser closes a `<p>` before a `<ul>`.
function nestedListSurface(paragraphMarkup: string) {
  const { scope, editor } = surface('')
  editor.innerHTML = ''
  const paragraph = document.createElement('p')
  paragraph.innerHTML = paragraphMarkup
  editor.append(paragraph)
  return { scope, editor }
}

/** The item markup WebKit wraps the paragraph's text in: a styled span and a trailing break. */
const webkitItem = (text: string) =>
  `<li><span style="font-family: var(--font-sans);">${text}</span><br></li>`

const lines = (...rows: string[]) => rows.join('\n')

/** Loads a note the way the host does, which is what lets untouched blocks save as they were. */
function loaded(markdown: string) {
  const { scope, editor } = surface('')
  setMarkdown(scope, markdown, 1)
  return { scope, editor }
}

function retype(editor: HTMLElement, from: string, to: string) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const text = walker.currentNode
    if (text.textContent?.includes(from)) {
      text.textContent = text.textContent.replace(from, to)
      return
    }
  }
  throw new Error(`The surface does not show ${from}`)
}

describe('the editor document, from markdown and back', () => {
  it('preserves backslash-escaped emphasis markers and recognizes marks after an even escape', () => {
    const markdown = 'Multiply 5 \\* 3 \\* 2, then \\_hidden\\_ and \\\\*real*'
    const { scope, editor } = surface(markdown)
    expect(Array.from(editor.querySelectorAll('em'), (mark) => mark.textContent)).toEqual(['real'])
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('keeps emphasis typed after a backslash when a note is saved and reopened', () => {
    const { scope, editor } = surface('')
    editor.innerHTML = '<p><span>C:\\</span><em>folder</em></p>'
    const saved = currentMarkdown(scope)
    expect(saved).toBe('C:\\\\*folder*')
    expect(surface(saved).editor.querySelector('em')?.textContent).toBe('folder')
  })

  it('round-trips an image inside a link without turning it into link text', () => {
    const markdown = '[![CI](badge.svg)](https://example.com/actions)'
    const { scope, editor } = surface(markdown)
    expect(editor.querySelector('a > img')?.getAttribute('alt')).toBe('CI')
    expect(editor.querySelector('a')?.getAttribute('href')).toBe('https://example.com/actions')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('keeps web links and relative images without activating app-specific schemes', () => {
    const { editor } = surface(
      '[Guide](https://example.com) ![Diagram](./diagram.png) [Other](example-app:open)'
    )
    expect(Array.from(editor.querySelectorAll('a'), (link) => link.getAttribute('href'))).toEqual([
      'https://example.com'
    ])
    expect(editor.querySelector('img')?.getAttribute('src')).toBe('./diagram.png')
    expect(editor.textContent).toContain('[Other](example-app:open)')
  })

  it('writes spaces outside marks and does not style spaced asterisks as emphasis', () => {
    const { scope, editor } = surface('')
    editor.innerHTML = '<p><b>hello </b>world and<i> more</i></p>'
    expect(currentMarkdown(scope)).toBe('**hello** world and *more*')

    const read = surface('area = 2 * 3 * 4; **hello **world; ~~ a ~~')
    expect(read.editor.querySelector('em, strong, s')).toBeNull()
  })

  it('renders and serializes nested bullet, ordered and task lists with indentation intact', () => {
    const markdown = [
      '- Parent',
      '  1. Ordered child',
      '    - [x] Done task',
      '    - [ ] Open task',
      '- Sibling'
    ].join('\n')

    const { scope, html } = surface(markdown)

    expect(html).toContain(
      '<ul><li><p>Parent</p><ol start="1"><li value="1" data-list-number="1"><p>Ordered child</p>'
    )
    expect(html).toContain('<ul data-type="taskList">')
    expect(html).toContain('<li><p>Sibling</p></li></ul>')
    expect(currentMarkdown(scope)).toBe(markdown.replaceAll('\n    - [', '\n     - ['))
  })

  // Both engines leave `insertUnorderedList` over `<p>alpha</p>` as `<p><ul>…</ul></p>`.
  it('serializes a bullet list the engine nested inside a paragraph, as the flat shape does', () => {
    const { scope, editor } = nestedListSurface(
      `<ul>${webkitItem('alpha')}${webkitItem('beta')}</ul>`
    )

    expect(editor.querySelector('ul')?.parentElement?.tagName).toBe('P')
    const markdown = lines('- alpha', '- beta')
    expect(currentMarkdown(scope)).toBe(markdown)
    // The flat shape the renderer produces from that same source, so the two shapes agree.
    expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
  })

  it('serializes a numbered list the engine nested inside a paragraph', () => {
    const { scope, editor } = nestedListSurface(
      `<ol>${webkitItem('first')}${webkitItem('second')}</ol>`
    )

    expect(editor.querySelector('ol')?.parentElement?.tagName).toBe('P')
    expect(currentMarkdown(scope)).toBe(lines('1. first', '2. second'))
  })

  it('reads a paragraph that holds a list and text around it as separate blocks', () => {
    const { scope, editor } = nestedListSurface(
      'before the list<ul><li>solo</li></ul><div>after the list</div>'
    )

    expect(editor.querySelector('ul')?.parentElement?.tagName).toBe('P')
    expect(currentMarkdown(scope)).toBe(
      lines('before the list', '', '- solo', '', 'after the list')
    )
  })

  it('renders markdown entities as characters without double-escaping them', () => {
    const { html } = surface('R&D &amp; Sales and &lt;tag&gt;')

    expect(html).toContain('R&amp;D &amp; Sales and &lt;tag&gt;')
    expect(html).not.toContain('&amp;amp;')
  })

  it('preserves explicit ordered-list numbering through the round trip', () => {
    const markdown = lines('3. Third step', '4. Fourth step')
    const { scope, html } = surface(markdown)

    expect(html).toContain('<ol start="3">')
    expect(html).toContain('data-list-number="3"')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('serializes ordered lists from the parent start when item metadata is missing', () => {
    // A paste leaves a list start with no item numbers.
    document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
    const editor = document.getElementById('editor')!
    editor.innerHTML = '<ol start="8"><li><p>Pasted step</p></li><li><p>Inserted step</p></li></ol>'

    expect(listMarkdown(editor.firstElementChild!)).toBe(
      lines('8. Pasted step', '9. Inserted step')
    )
  })

  it('renders task checkboxes as disabled while the surface is read-only', () => {
    expect(surface('- [ ] Read-only task', { editable: false }).html).toContain(
      'type="checkbox" disabled'
    )
    expect(surface('- [ ] Editable task').html).not.toContain('disabled')
  })

  it('round-trips every block the toolbar can produce', () => {
    const markdown = [
      '# Title',
      '',
      'Body with **bold**, *italic*, ~~strike~~ and `code`.',
      '',
      '> Quoted line',
      '',
      '| a | b |',
      '| --- | --- |',
      '| 1 | 2 |',
      '',
      '```ts',
      'const x = 1',
      '```',
      '',
      '---',
      '',
      '[docs](https://example.com/docs)',
      '',
      '![alt](https://example.com/a.png)'
    ].join('\n')

    expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
  })

  // Bare markers once looped forever; the `ok` rows are the control.
  it.each([
    ['# ', '<p># </p>'],
    ['- ', '<p>- </p>'],
    ['1. ', '<p>1. </p>'],
    ['# ok', '<h1>ok</h1>'],
    ['- ok', '<ul><li><p>ok</p></li></ul>']
  ])('makes progress on a marker with nothing after it: %j', (markdown, html) => {
    const scope = createRichMarkdownEditorScope(quietRichMarkdownEditorHost())
    expect(markdownToHtml(scope, markdown)).toBe(html)
  })

  it('renders no link for a javascript: URL, which is the one scheme it filters', () => {
    const { html } = surface('[tap](javascript:alert(1))')
    expect(html).not.toContain('<a')
    expect(html).not.toContain('href')
  })

  it('round-trips a code block that holds a fence of its own', () => {
    const markdown = lines('````', '```', 'nested', '```', '````')
    const { scope, html } = surface(markdown)

    expect(html).toContain('<pre data-language=""><code>```\nnested\n```</code></pre>')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('round-trips a table cell that holds a pipe, and the backslash that hid it', () => {
    const markdown = lines('| a \\| b | c\\\\d |', '| --- | --- |', '| 1 \\| 2 | 3 |')
    const { scope, html } = surface(markdown)

    expect(html).toContain('<th>a | b</th><th>c\\\\d</th>')
    expect(html).toContain('<td>1 | 2</td><td>3</td>')
    expect(currentMarkdown(scope)).toBe(markdown)
  })

  it('keeps code entities, quote fences and titled links through a rich edit', () => {
    const markdown = [
      '> A literal `` `tick` &amp; ``',
      '>',
      '> ```ts additional info',
      '> a < b && c > d',
      '> ```',
      '',
      'https://example.com/doc',
      '',
      '[Docs](https://example.com/doc "Read me")'
    ].join('\n')
    const { scope, editor } = surface(markdown)
    expect(editor.querySelector('blockquote pre code')?.textContent).toBe('a < b && c > d')
    expect(editor.querySelector('a[title]')?.getAttribute('href')).toBe('https://example.com/doc')
    expect(currentMarkdown(scope)).toBe(markdown)
  })
})

describe('a note edited in one place', () => {
  const note = lines(
    '',
    'Setext title',
    '===',
    '',
    '',
    '* wrapped item',
    '  goes on here',
    '* next item',
    '',
    '1) step',
    '',
    '   second paragraph',
    '2) last step',
    'lazy line',
    '',
    '    def a():',
    '',
    '        return 1',
    '',
    'Middle _text_',
    '',
    '~~~py',
    'first',
    '',
    '',
    '    indented',
    '~~~',
    '| left | right |',
    '|:-----|------:|',
    '| 1    |     2 |',
    '',
    ''
  )

  it.each(['\n', '\r\n'])(
    'saves every other block as the file had it, with %j line ends',
    (eol) => {
      const markdown = note.replaceAll('\n', eol)
      const { scope, editor } = loaded(markdown)
      expect(currentMarkdown(scope)).toBe(markdown)
      retype(editor, 'Middle', 'Edited')
      expect(currentMarkdown(scope)).toBe(markdown.replace('Middle _text_', 'Edited *text*'))
    }
  )

  it('keeps wrapped lines and paragraphs inside the items of the list being edited', () => {
    const markdown = lines(
      '1. wrapped step',
      '   goes on **here',
      '   and here**<br />after a break',
      '',
      '   second paragraph',
      '   - child',
      '     goes on too',
      '2. next step'
    )
    const { scope, editor } = loaded(markdown)
    expect(editor.children).toHaveLength(1)
    retype(editor, 'next step', 'edited step')
    expect(currentMarkdown(scope)).toBe(markdown.replace('next step', 'edited step'))
  })

  it('saves a ticked task without changing the wrapped task beside it', () => {
    const { scope, editor } = loaded(lines('- [ ] wrapped task', '  goes on here', '- [ ] next'))
    editor.querySelectorAll('input')[1]!.checked = true
    expect(currentMarkdown(scope)).toBe(lines('- [ ] wrapped task', '  goes on here', '- [x] next'))
  })

  it('shows indented and tilde-fenced code as code, and saves an edit to it as code', () => {
    const { scope, editor } = loaded(
      lines('    def a():', '        return 1', '', '~~~py', 'x', '~~~', '', 'end')
    )
    expect(Array.from(editor.querySelectorAll('pre'), (block) => block.textContent)).toEqual([
      'def a():\n    return 1',
      'x'
    ])
    retype(editor, 'return 1', 'return 2')
    expect(currentMarkdown(scope)).toBe(
      lines('```', 'def a():', '    return 2', '```', '', '~~~py', 'x', '~~~', '', 'end')
    )
  })

  it('does not turn the text of a nested item into code when its list is deleted', () => {
    const markdown = lines('- a', '  - b', '    - c', '', '  under a', '', '    under b', '', 'end')
    const { scope, editor } = loaded(markdown)
    expect(editor.querySelector('pre')).toBeNull()
    expect(currentMarkdown(scope)).toBe(markdown)
    editor.querySelector('ul')!.remove()
    editor.querySelector('p')!.remove()
    expect(currentMarkdown(scope)).toBe(lines('under b', '', 'end'))
  })

  it('keeps an edited paragraph apart from the table right above it', () => {
    const table = lines('| a |', '| --- |', '| 1 |')
    const { scope, editor } = loaded(lines(table, 'tail'))
    retype(editor, 'tail', 'one | two')
    expect(currentMarkdown(scope)).toBe(lines(table, '', 'one | two'))
  })
})
