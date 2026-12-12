import type { Nodes } from 'mdast'
import { describe, expect, it } from 'vitest'
import { markdownPromptSection } from '../../../src/shared/text-generation/markdown-prompt-section'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

function nodeTypes(node: Nodes): string[] {
  return [node.type, ...('children' in node ? node.children.flatMap(nodeTypes) : [])]
}

const TAG_LINE = /^<\/?[a-z_]+>$/

/** The paragraphs of plain text a section leaves, not counting its own tag lines. */
function literalText(source: string): string[] {
  return parseMobileMarkdownTree(source, false).children.flatMap((node) =>
    node.type === 'paragraph' &&
    node.children.length === 1 &&
    node.children[0]?.type === 'text' &&
    !TAG_LINE.test(node.children[0].value)
      ? [node.children[0].value]
      : []
  )
}

const HOSTILE = [
  'first ]]> second ]]> third',
  '# Not a heading',
  '',
  '[hostile link](https://hostile.invalid/md)',
  '<a href="https://hostile.invalid/html">html link</a> <img src="https://hostile.invalid/i.png">',
  '',
  '',
  '',
  '- not a list <tag> &amp; <![CDATA[ marker ]]]]> ::quirky-visual{kind="x"}',
  ' ]]><![CDATA[> end'
].join('\n')

describe('a CDATA block in the phone Markdown', () => {
  it('draws its data exactly, through blank lines and literal terminators', () => {
    expect(literalText(markdownPromptSection('context', HOSTILE))).toEqual([HOSTILE])
  })

  it.each([
    ['plain', 'plain'],
    ['a lone terminator', ']]>'],
    ['two terminators in a row', ']]>]]>'],
    ['a terminator before a reopener', ']]><![CDATA[>'],
    ['an extra bracket', ']]]>'],
    ['edge newlines', '\nbody\n'],
    ['nothing', '']
  ])('hands back %s unchanged', (_label, data) => {
    const [drawn] = literalText(markdownPromptSection('context', data)) ?? []
    expect(drawn ?? '').toBe(data)
  })

  it('makes no heading, link, image, list or HTML node from the data', () => {
    const types = nodeTypes(
      parseMobileMarkdownTree(markdownPromptSection('context', HOSTILE), false)
    )
    for (const forbidden of ['heading', 'link', 'image', 'list', 'listItem', 'html']) {
      expect(types).not.toContain(forbidden)
    }
  })

  it('ends at its real terminator, so authored Markdown after it still draws', () => {
    const types = nodeTypes(
      parseMobileMarkdownTree(
        `${markdownPromptSection('context', HOSTILE)}\n\n# Real heading\n\n[real link](https://ok.invalid/)`,
        false
      )
    )
    expect(types).toContain('heading')
    expect(types).toContain('link')
  })

  it('leaves ordinary authored Markdown and HTML alone', () => {
    const types = nodeTypes(
      parseMobileMarkdownTree(
        '# Title\n\n[link](https://ok.invalid/)\n\n<details><summary>s</summary>b</details>',
        false
      )
    )
    expect(types).toEqual(expect.arrayContaining(['heading', 'link', 'details']))
  })
})
