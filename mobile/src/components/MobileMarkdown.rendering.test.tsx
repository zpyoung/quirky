import { createElement, type ComponentProps } from 'react'
import { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { colors } from '../theme/mobile-theme'
import { MobileMarkdown } from './MobileMarkdown'
import { styles } from './mobile-markdown-styles'

const openURL = vi.fn((_url: string) => Promise.resolve())
const onOpenFile = vi.fn()

vi.mock('react-native', async () =>
  (await import('../test-support/native-module-stubs')).reactNativeStub({
    Linking: { openURL: (url: string) => openURL(url) }
  })
)
vi.mock('./pr-sidebar/MermaidDiagram', () => ({ MermaidDiagram: 'MermaidDiagram' }))

beforeEach(() => {
  openURL.mockClear()
  onOpenFile.mockClear()
})

type MarkdownProps = ComponentProps<typeof MobileMarkdown>

const markdown = (content: string, props: Partial<MarkdownProps> = {}) =>
  createElement(MobileMarkdown, { content, ...props })

function render(content: string, props: Partial<MarkdownProps> = {}): ReactTestRenderer {
  return mountTree(markdown(content, props))
}

function update(tree: ReactTestRenderer, content: string, props: Partial<MarkdownProps> = {}) {
  act(() => tree.update(markdown(content, props)))
}

function flatten(node: ReactTestInstance | string): string {
  return typeof node === 'string' ? node : node.children.map(flatten).join('')
}

const isText = (node: ReactTestInstance): boolean => String(node.type) === 'Text'

const isPressableText = (node: ReactTestInstance): boolean =>
  isText(node) && typeof node.props.onPress === 'function'

/** Every Text not inside another Text, in reading order: what the reader sees, block by block. */
function texts(tree: ReactTestRenderer): string[] {
  return tree.root
    .findAll((node) => isText(node) && !(node.parent && hasTextAncestor(node.parent)))
    .map(flatten)
}

function hasTextAncestor(node: ReactTestInstance): boolean {
  return isText(node) || (node.parent !== null && hasTextAncestor(node.parent))
}

/** Presses the one tappable span reading `label`. */
function press(tree: ReactTestRenderer, label: string): void {
  const target = tree.root.find((node) => isPressableText(node) && flatten(node) === label)
  act(() => target.props.onPress())
}

describe('MobileMarkdown rendering', () => {
  it.each([
    [
      'C1: nested lists keep their own markers and numbers',
      '1. **Frontend**\n   - React\n   - Vite\n2. Backend',
      ['1.', 'Frontend', '-', 'React', '-', 'Vite', '2.', 'Backend']
    ],
    [
      'C1: blank lines keep one list, and a list cut short keeps its numbers',
      '1. Install\n\n   Pulls in everything.\n\n2. Build\n\nDone.\n\n3. Ship',
      ['1.', 'Install', 'Pulls in everything.', '2.', 'Build', 'Done.', '3.', 'Ship']
    ],
    [
      'C1: a wrapped item stays one item',
      '- a long item\nwrapped at sixty\n- next',
      ['-', 'a long item\nwrapped at sixty', '-', 'next']
    ],
    [
      'C1: a number starting a wrapped line is not a list',
      'We counted to\n42. Then we stop.',
      ['We counted to\n42. Then we stop.']
    ],
    [
      'C2: code, links and emphasis inside bold',
      'Edit **`file.ts`** per **[docs](https://x.com)**, ***both***, *a **b** c*, **bold _ital_**',
      ['Edit file.ts per docs, both, a b c, bold ital']
    ],
    [
      'C4: a fence with an unusual language tag',
      '```c++\nint x;\n```\nAfter.\n\n```ts title="a.ts"\nconst a = 1\n```',
      ['c++', 'int x;', 'After.', 'ts', 'const a = 1']
    ],
    [
      'C5: tilde and four-backtick fences, with HTML inside left alone',
      '~~~html\n<div className="a"><span>Hi</span></div>\n~~~\n\n````md\n```js\nx\n```\n````',
      ['html', '<div className="a"><span>Hi</span></div>', 'md', '```js\nx\n```']
    ],
    [
      'C6: a fence under a list step',
      '1. Install:\n   ```bash\n   pnpm i\n   ```\n2. Run',
      ['1.', 'Install:', 'bash', 'pnpm i', '2.', 'Run']
    ],
    [
      'C7: a table right under a sentence',
      'Here:\n| a | b |\n| --- | --- |\n| 1 | 2 |',
      ['Here:', 'a', 'b', '1', '2']
    ],
    ['C8: short separator rows', '| a | b |\n|:-|-:|\n| 1 | 2 |', ['a', 'b', '1', '2']],
    [
      'C9: a line break inside a table cell',
      '| Flag | Note |\n| --- | --- |\n| -f | Skips checks<br>Use with care |',
      ['Flag', 'Note', '-f', 'Skips checks\nUse with care']
    ],
    ['C14: backslash escapes', '\\*not italic\\* a\\_b a \\| b \\#', ['*not italic* a_b a | b #']],
    ['C15: lone asterisks', '2 * 3 * 4 and *.ts and *.tsx', ['2 * 3 * 4 and *.ts and *.tsx']],
    ['C16: inline code holding a backtick', '``a`b``', ['a`b']],
    [
      'C18: blocks inside a quote',
      '> - a\n>\n> ```sh\n> ls\n> ```\n> > inner',
      ['-', 'a', 'sh', 'ls', 'inner']
    ],
    ['C19: underlined headings and closing hashes', 'Title\n=====\n\n## Sub ##', ['Title', 'Sub']],
    [
      'a README header block reads as its heading',
      '<h1 align="center">Quirky</h1>\n\nText',
      ['Quirky', 'Text']
    ]
  ])('%s', (_name, content, expected) => {
    expect(texts(render(content))).toEqual(expected)
  })

  it('C12: opens a link with brackets in it, and one with a title, at their own address', () => {
    const tree = render(
      '[wiki](https://en.wikipedia.org/wiki/Foo_(bar)) and [docs](https://x.com/a "The docs")'
    )
    press(tree, 'wiki')
    expect(openURL).toHaveBeenLastCalledWith('https://en.wikipedia.org/wiki/Foo_(bar)')
    press(tree, 'docs')
    expect(openURL).toHaveBeenLastCalledWith('https://x.com/a')
  })

  it('C13: opens an angle-bracket link without its brackets', () => {
    const tree = render('Open <http://localhost:3000>.')
    expect(texts(tree)).toEqual(['Open http://localhost:3000.'])
    press(tree, 'http://localhost:3000')
    expect(openURL).toHaveBeenLastCalledWith('http://localhost:3000')
  })

  it('C17: resolves a reference link and draws a footnote', () => {
    const tree = render(
      'See [the docs][1] and a note[^1].\n\n[1]: https://example.com/docs\n\n[^1]: The note.'
    )
    expect(texts(tree)).toEqual(['See the docs and a note[1].', '[1]', 'The note.'])
    press(tree, 'the docs')
    expect(openURL).toHaveBeenLastCalledWith('https://example.com/docs')
  })

  it('C21: closes open markup while a reply grows, and never links a half-written address', () => {
    expect(texts(render('2 * 3 is six.\n\nRead **src/main/ses', { growing: true }))).toEqual([
      '2 * 3 is six.',
      'Read src/main/ses'
    ])
    const tree = render('See [config loader](https://exa', { growing: true })
    expect(texts(tree)).toEqual(['See config loader'])
    expect(tree.root.findAll((node) => typeof node.props.onPress === 'function')).toEqual([])
  })
})

describe('MobileMarkdown tone', () => {
  /** The style a span with exactly `text` draws with, nested arrays flattened in order. */
  function styleOf(root: ReactTestInstance, text: string): Record<string, unknown> {
    const flattenStyle = (style: unknown): Record<string, unknown> =>
      Array.isArray(style)
        ? Object.assign({}, ...style.map(flattenStyle))
        : typeof style === 'object' && style !== null
          ? { ...style }
          : {}
    const span = root.find(
      (node) => isText(node) && node.children.length === 1 && node.children[0] === text
    )
    return flattenStyle(span.props.style)
  }

  it("draws your own message in desktop's strong chat text, and leaves the agent's prose as it was", () => {
    const content = 'Plain **bold** [docs](https://example.com) `code`'
    const tree = render(content, { tone: 'userMessage' })
    const own = tree.root
    expect(styleOf(own, 'bold').color).toBe(colors.chatForegroundStrong)
    expect(styleOf(own, 'docs').color).toBe(colors.accent)

    update(tree, content)
    expect(styleOf(tree.root, 'bold').color).toBe(colors.textPrimary)
    expect(styleOf(tree.root, 'docs').color).toBe(colors.accent)
  })

  it('keeps the default palette inside a table, which keeps its dark surface', () => {
    const content = '| **Head** | [docs](https://example.com) |\n| --- | --- |\n| a | b |'
    const tree = render(content, { tone: 'userMessage' })
    expect(styleOf(tree.root, 'Head').color).toBe(colors.textPrimary)
    expect(styleOf(tree.root, 'docs').color).toBe(colors.accent)
  })

  it('zooms every block with the text, not only paragraphs', () => {
    const content = [
      '## Title',
      '> quoted',
      '```ts\nconst a = 1\n```',
      'Use `code` here.',
      '| Cell |\n| --- |\n| x |'
    ].join('\n\n')
    const tree = render(content)
    const labels = ['Title', 'quoted', 'const a = 1', 'code', 'Cell']
    const original = labels.map((label) => styleOf(tree.root, label).fontSize)
    update(tree, content, { textScale: 2 })
    expect(labels.map((label) => styleOf(tree.root, label).fontSize)).toEqual(
      original.map((fontSize) => Number(fontSize) * 2)
    )
  })
})

it('renders document images through the image renderer, including reference syntax', () => {
  const renderImage = vi.fn((href: string, alt: string) => createElement('View', { href, alt }))
  render(
    '![Architecture](assets/diagram.png)\n\n![Reference][diagram]\n\n[diagram]: assets/other.png',
    { renderImage }
  )
  expect(renderImage).toHaveBeenCalledWith('assets/diagram.png', 'Architecture')
  expect(renderImage).toHaveBeenCalledWith('assets/other.png', 'Reference')
})

describe('MobileMarkdown file links', () => {
  const renderFiles = (content: string) => render(content, { onOpenFile })
  const pressables = (tree: ReactTestRenderer) => tree.root.findAll(isPressableText)

  function tap(tree: ReactTestRenderer, label: string): void {
    const target = pressables(tree).find((node) => flatten(node) === label)
    expect(target, `no pressable text ${JSON.stringify(label)}`).toBeDefined()
    target!.props.onPress()
  }

  it('preserves a long unmatched bracket run as literal rendered text', () => {
    const text = '['.repeat(60_000)
    const tree = renderFiles(text)
    expect(flatten(tree.root)).toBe(text)
    expect(pressables(tree)).toEqual([])
  })

  it('links the inner label of a nested bracket, and names an empty image label', () => {
    const tree = renderFiles('[[nested](https://example.com) ![](https://example.com/image)')
    expect(flatten(tree.root)).toBe('[nested image')
    tap(tree, 'nested')
    expect(openURL).toHaveBeenLastCalledWith('https://example.com')
    tap(tree, 'image')
    expect(openURL).toHaveBeenLastCalledWith('https://example.com/image')
  })

  it.each([
    [
      'a tapped POSIX absolute path in prose',
      'Edit /Users/me/wt/src/app.tsx now',
      '/Users/me/wt/src/app.tsx',
      '/Users/me/wt/src/app.tsx'
    ],
    [
      'a tapped path:line citation in prose',
      'see src/foo.ts:42 for the fix',
      'src/foo.ts:42',
      'src/foo.ts:42'
    ],
    ['a file: href', '[artifact](file:///tmp/out/result.json)', 'artifact', '/tmp/out/result.json'],
    ['a path inside a bold span', 'changed **src/foo.ts** heavily', 'src/foo.ts', 'src/foo.ts'],
    [
      'an inline-code path:line citation',
      'fix `src/foo.ts:42` now',
      'src/foo.ts:42',
      'src/foo.ts:42'
    ]
  ])('sends %s to the file opener', (_name, content, label, opened) => {
    tap(renderFiles(content), label)
    expect(onOpenFile).toHaveBeenCalledWith(opened)
  })

  it('routes a relative markdown href to the file opener with its #L line', () => {
    tap(renderFiles('read [the plan](docs/plan.md#L7) first'), 'the plan')
    expect(onOpenFile).toHaveBeenCalledWith('docs/plan.md:7')
    expect(openURL).not.toHaveBeenCalled()
  })

  it('keeps East Asian prose punctuation outside an inferred URL', () => {
    const url = 'https://example.com/文書'
    const tree = renderFiles(`（${url}）。次`)
    expect(flatten(tree.root)).toBe(`（${url}）。次`)
    tap(tree, url)
    expect(openURL).toHaveBeenCalledExactlyOnceWith('https://example.com/%E6%96%87%E6%9B%B8')
  })

  it('keeps web links on the system browser', () => {
    tap(renderFiles('go to [site](https://example.com/docs)'), 'site')
    expect(openURL).toHaveBeenCalledWith('https://example.com/docs')
    expect(onOpenFile).not.toHaveBeenCalled()
  })

  it('drops unknown-scheme hrefs without opening anything', () => {
    tap(renderFiles('[ide](editor://file/x.ts)'), 'ide')
    expect(openURL).not.toHaveBeenCalled()
    expect(onOpenFile).not.toHaveBeenCalled()
  })

  it('keeps snake_case paths whole instead of shredding them as emphasis', () => {
    const tree = renderFiles('compare src/foo_bar.ts and src/baz_qux.ts now')
    tap(tree, 'src/foo_bar.ts')
    tap(tree, 'src/baz_qux.ts')
    expect(onOpenFile).toHaveBeenNthCalledWith(1, 'src/foo_bar.ts')
    expect(onOpenFile).toHaveBeenNthCalledWith(2, 'src/baz_qux.ts')
  })

  it('keeps markdown links between snake_case paths tappable', () => {
    const content =
      'Updated src/foo_bar.py; see [the PR](https://example.com/x) before src/baz_qux.py'
    tap(renderFiles(content), 'the PR')
    expect(openURL).toHaveBeenCalledWith('https://example.com/x')
  })

  it('opens a dunder path as one link', () => {
    tap(renderFiles('see a/__tests__/x.ts now'), 'a/__tests__/x.ts')
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith('a/__tests__/x.ts')
  })

  it('excludes trailing sentence punctuation from autolinks', () => {
    tap(renderFiles('see https://example.com/a.'), 'https://example.com/a')
    expect(openURL).toHaveBeenCalledWith('https://example.com/a')
  })

  it('renders paths as plain text without onOpenFile', () => {
    expect(pressables(render('Edit src/app/Main.tsx now'))).toHaveLength(0)
  })
})

type TestNode = {
  type: string
  props: Record<string, unknown>
  children: (TestNode | string)[] | null
}

/** Every Text that is not nested inside another Text, paired with the full prose
 *  it renders. Nested inline spans inherit selection, so only these carry it. */
function outermostTextNodes(
  node: TestNode | string,
  insideText = false
): { text: string; selectable: boolean }[] {
  if (typeof node === 'string') {
    return []
  }
  const children = node.children ?? []
  if (node.type === 'Text' && !insideText) {
    return [{ text: flattenJson(node), selectable: node.props.selectable === true }]
  }
  return children.flatMap((child) => outermostTextNodes(child, insideText || node.type === 'Text'))
}

function flattenJson(node: TestNode | string): string {
  if (typeof node === 'string') {
    return node
  }
  return (node.children ?? []).map(flattenJson).join('')
}

function renderMarkdown(props: Parameters<typeof MobileMarkdown>[0]): TestNode {
  const renderer = mountTree(createElement(MobileMarkdown, { rangeSelectable: true, ...props }))
  return renderer.toJSON() as unknown as TestNode
}

function selectableFor(tree: TestNode, needle: string): boolean {
  const match = outermostTextNodes(tree).find((entry) => entry.text.includes(needle))
  if (!match) {
    throw new Error(`no Text rendered "${needle}"`)
  }
  return match.selectable
}

describe('MobileMarkdown selection', () => {
  // Paragraphs are the default block for agent prose, and were the one block
  // type left non-selectable when the others gained it.
  it.each([
    ['paragraph', 'Paragraph prose here.'],
    ['heading', 'Heading prose'],
    ['quote', 'Quote prose'],
    ['code', 'const code = 1'],
    ['list item', 'List item prose'],
    ['table header', 'Head A'],
    ['table cell', 'Cell A']
  ])('makes %s prose selectable', (_label, needle) => {
    const content = [
      '# Heading prose',
      '',
      'Paragraph prose here.',
      '',
      '> Quote prose',
      '',
      '```ts',
      'const code = 1',
      '```',
      '',
      '- List item prose',
      '',
      '| Head A | Head B |',
      '| --- | --- |',
      '| Cell A | Cell B |'
    ].join('\n')
    expect(selectableFor(renderMarkdown({ content }), needle)).toBe(true)
  })

  it('makes the empty-content fallback selectable', () => {
    const tree = renderMarkdown({ content: '', fallback: 'Fallback prose' })
    expect(selectableFor(tree, 'Fallback prose')).toBe(true)
  })

  it('keeps inline spans inside their selectable block rather than splitting it', () => {
    const tree = renderMarkdown({ content: 'Prose with `code` and **bold** inline.' })
    const blocks = outermostTextNodes(tree)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]!.selectable).toBe(true)
    expect(blocks[0]!.text).toBe('Prose with code and bold inline.')
  })
})

/** Each rendered table row's cell styles, header row first. */
function renderTableCellStyles(content: string): unknown[][] {
  const rows = render(content).root.findAll((node) => node.props.style === styles.tableRow)
  return rows.map((row) =>
    row.children.map((cell) => (typeof cell === 'string' ? undefined : cell.props.style))
  )
}

function cellWidth(style: unknown): number {
  for (const entry of [style].flat()) {
    if (entry && typeof entry === 'object' && 'width' in entry && typeof entry.width === 'number') {
      return entry.width
    }
  }
  throw new Error('table cell has no width')
}

function markdownTable(headers: string[], rows: string[][]): string {
  return [headers, headers.map(() => '---'), ...rows]
    .map((row) => `| ${row.join(' | ')} |`)
    .join('\n')
}

describe('MobileMarkdown tables', () => {
  it('renders every row and column with one width per column', () => {
    const headers = Array.from({ length: 10 }, (_, column) => `Column ${column}`)
    const rows = Array.from({ length: 50 }, (_, row) =>
      headers.map((_, column) => (row === 7 && column === 3 ? 'a much longer cell value' : 'x'))
    )
    const cellStyles = renderTableCellStyles(markdownTable(headers, rows))

    expect(cellStyles.map((row) => row.length)).toEqual(Array.from({ length: 51 }, () => 10))
    const widths = cellStyles.map((row) => row.map(cellWidth))
    for (const row of widths) {
      expect(row).toEqual(widths[0])
    }
    expect(widths[0]![3]).toBeGreaterThan(widths[0]![2]!)
  })

  it('sizes a column by the text it draws, not its markdown source', () => {
    const [widths] = renderTableCellStyles(
      markdownTable(
        ['A', 'B', 'C'],
        [['docs', '[docs](https://example.com/a/very/long/path)', '文档文档']]
      )
    ).map((row) => row.map(cellWidth))

    expect(widths![1]).toBe(widths![0])
    expect(widths![2]).toBeGreaterThan(widths![0]!)
  })
})

function mermaidCount(tree: ReactTestRenderer): number {
  return tree.root.findAllByType('MermaidDiagram' as never).length
}

function firstMermaid(tree: ReactTestRenderer) {
  return tree.root.findByType('MermaidDiagram' as never)
}

describe('MobileMarkdown mermaid routing', () => {
  it('routes a closed mermaid fence to MermaidDiagram', () => {
    const tree = render('```mermaid\ngraph TD; A-->B\n```')
    expect(mermaidCount(tree)).toBe(1)
  })

  it('keeps a streaming (unterminated) mermaid fence as raw code', () => {
    const tree = render('```mermaid\ngraph TD; A-->B')
    expect(mermaidCount(tree)).toBe(0)
  })

  it('keeps identical sibling diagrams uniquely keyed', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const diagram = '```mermaid\ngraph TD; A-->B\n```'
    const tree = render(`${diagram}\n\n${diagram}`)
    const warnings = consoleError.mock.calls.flat().join(' ')
    expect(mermaidCount(tree)).toBe(2)
    expect(warnings).not.toContain('same key')
    consoleError.mockRestore()
  })

  it('preserves a completed diagram while later prose streams', () => {
    const diagram = '```mermaid\ngraph TD; A-->B\n```'
    const tree = render(diagram)
    const initial = firstMermaid(tree)
    act(() => tree.update(markdown(`${diagram}\n\nNext`)))
    expect(firstMermaid(tree)).toBe(initial)
  })

  it('remounts a diagram when its source changes', () => {
    const tree = render('```mermaid\ngraph TD; A-->B\n```')
    const initial = firstMermaid(tree)
    act(() => tree.update(markdown('```mermaid\ngraph TD; A-->C\n```')))
    expect(firstMermaid(tree)).not.toBe(initial)
  })

  it('does not route other code fences to MermaidDiagram', () => {
    const tree = render('```ts\nconst a = 1\n```')
    expect(mermaidCount(tree)).toBe(0)
  })
})
