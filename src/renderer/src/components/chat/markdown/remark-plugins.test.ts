import type { Root } from 'mdast'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { describe, expect, it } from 'vitest'
import { remarkHtmlAllowlist } from './remark-html-allowlist'
import { remarkMark } from './remark-mark'
import { collectChipTargets, inlineCodeChip, remarkChips } from './remark-chips'

type Node = {
  type: string
  value?: string
  data?: { hName?: string; hProperties?: Record<string, unknown> }
  children?: Node[]
}

function run(text: string, plugin: () => (tree: Root) => void): Node {
  const processor = unified().use(remarkParse)
  const tree = processor.parse(text)
  plugin()(tree)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mdast Root and the structural Node used for assertions describe the same tree
  return tree as unknown as Node
}

function find(tree: Node, predicate: (node: Node) => boolean): Node[] {
  const found: Node[] = []
  const walk = (node: Node): void => {
    if (predicate(node)) {
      found.push(node)
    }
    for (const child of node.children ?? []) {
      walk(child)
    }
  }
  walk(tree)
  return found
}

describe('chip helpers', () => {
  it('inlineCodeChip accepts only code that is wholly a path or a filename', () => {
    expect(inlineCodeChip('src/a.ts:4')?.target).toEqual({
      kind: 'path',
      path: 'src/a.ts',
      line: 4
    })
    expect(inlineCodeChip('logic.md')?.target).toEqual({ kind: 'path', path: 'logic.md' })
    expect(inlineCodeChip('see src/a.ts')).toBeNull()
    expect(inlineCodeChip('QRK-38')).toBeNull()
  })

  it('collectChipTargets reads prose and path-only inline code but not fences, links or definitions', () => {
    const text = [
      'see src/a.ts:4 and `src/b.ts` and `logic.md` and `not a path` and `QRK-9`',
      'QRK-38 in PR #770 at 411a6511d1, not #771',
      '',
      '[src/in-label.ts QRK-1](src/in-target.ts) and [ref label src/ref.ts][r]',
      '',
      '[r]: src/definition.ts',
      '',
      '```',
      'src/fenced.ts QRK-2 a1b2c3d',
      '```'
    ].join('\n')
    expect(collectChipTargets(text)).toEqual([
      { kind: 'path', path: 'src/a.ts', line: 4 },
      { kind: 'path', path: 'src/b.ts' },
      { kind: 'path', path: 'logic.md' },
      { kind: 'issue', key: 'QRK-38' },
      { kind: 'pr', number: 770 },
      { kind: 'commit', rev: '411a6511d1' }
    ])
  })

  it('collectChipTargets lists each distinct target once, in order', () => {
    expect(collectChipTargets('b/x.ts then QRK-1 then b/x.ts and QRK-1')).toEqual([
      { kind: 'path', path: 'b/x.ts' },
      { kind: 'issue', key: 'QRK-1' }
    ])
  })
})

describe('remarkChips', () => {
  it('splits prose mentions into marked inline code that keeps the written text', () => {
    const tree = run('open src/a.ts:4 for QRK-38 now', remarkChips)
    const chips = find(tree, (node) => node.type === 'inlineCode')
    expect(chips.map((chip) => chip.value)).toEqual(['src/a.ts:4', 'QRK-38'])
    expect(chips.map((chip) => chip.data?.hProperties)).toEqual([
      { 'data-chip': 'path:src/a.ts:4' },
      { 'data-chip': 'issue:QRK-38' }
    ])
    expect(find(tree, (node) => node.type === 'text').map((node) => node.value)).toEqual([
      'open ',
      ' for ',
      ' now'
    ])
  })

  it('leaves links and code alone', () => {
    const tree = run(
      '[src/a.ts QRK-1](https://x.io) and `src/b.ts`\n\n```\nsrc/c.ts PR #3\n```',
      remarkChips
    )
    const marked = find(tree, (node) => node.data?.hProperties?.['data-chip'] !== undefined)
    expect(marked).toEqual([])
  })
})

describe('remarkMark', () => {
  it('turns ==text== into a mark', () => {
    const tree = run('a ==hit== b', remarkMark)
    const marks = find(tree, (node) => node.data?.hName === 'mark')
    expect(marks).toHaveLength(1)
    expect(marks[0]?.children?.[0]?.value).toBe('hit')
    expect(find(tree, (node) => node.type === 'text').map((node) => node.value)).toEqual([
      'a ',
      'hit',
      ' b'
    ])
  })

  it.each(['a == b == c', 'a ==\nb== c', 'a ==== b'])('leaves %j as text', (text) => {
    expect(find(run(text, remarkMark), (node) => node.data?.hName === 'mark')).toEqual([])
  })

  it('marks several highlights in one text node', () => {
    const tree = run('==a== and ==b==', remarkMark)
    expect(find(tree, (node) => node.data?.hName === 'mark')).toHaveLength(2)
  })
})

describe('remarkHtmlAllowlist', () => {
  const htmlOf = (text: string): string[] =>
    find(run(text, remarkHtmlAllowlist), (node) => node.type === 'html').map(
      (node) => node.value ?? ''
    )
  const textOf = (text: string): string =>
    find(run(text, remarkHtmlAllowlist), (node) => node.type === 'text')
      .map((node) => node.value)
      .join('')

  it('keeps allowed tags without their attributes', () => {
    expect(
      htmlOf(
        '<details open onclick="steal()" class="x"><summary style="color:red">Why</summary>Because</details>'
      )
    ).toEqual(['<details><summary>Why</summary>Because</details>'])
    expect(htmlOf('x <kbd class="a" onclick="x()">K</kbd>')).toEqual(['<kbd>', '</kbd>'])
  })

  it('normalizes br to a bare tag', () => {
    expect(htmlOf('a<br class="y">b')).toEqual(['<br>'])
  })

  it('turns every other html node into literal text', () => {
    expect(htmlOf('<script>window.__pwned = true</script>')).toEqual([])
    expect(textOf('<script>window.__pwned = true</script>')).toBe(
      '<script>window.__pwned = true</script>'
    )
    expect(textOf('<a href="https://evil.example" onclick="x()">raw link</a>')).toContain(
      '<a href="https://evil.example"'
    )
  })

  it('escapes a disallowed tag that sits next to an allowed one', () => {
    expect(htmlOf('<details><img src="https://x.io/p.gif"></details>')).toEqual([
      '<details>&lt;img src="https://x.io/p.gif"></details>'
    ])
  })
})
