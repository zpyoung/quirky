import { describe, expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

function nodes(source: string) {
  return parseMobileMarkdownTree(source, false).children
}

describe('Markdown reading', () => {
  it('distinguishes formulas from code, currency, and escaped dollars', () => {
    expect(nodes('Prices $10 and $20; `$notMath$`; \\$x; $x^2$.')).toMatchObject([
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: 'Prices $10 and $20; ' },
          { type: 'inlineCode', value: '$notMath$' },
          { type: 'text', value: '; $x; ' },
          { type: 'inlineMath', value: 'x^2' },
          { type: 'text', value: '.' }
        ]
      }
    ])
  })

  it('opens multiline and fenced math without consuming the following heading', () => {
    expect(nodes('$$\nx = 2\n$$\n\n# After\n\n```math\ny^2\n```')).toMatchObject([
      { type: 'math', value: 'x = 2' },
      { type: 'heading' },
      { type: 'math', value: 'y^2' }
    ])
    expect(nodes('$$ unclosed\n\n# After').map(({ type }) => type)).toEqual([
      'paragraph',
      'heading'
    ])
  })

  it('recognizes disclosure and workspace images without interpreting arbitrary HTML', () => {
    expect(
      nodes(
        '<details>\n<summary>More</summary>\n\n<img src="docs/a.png" alt="Diagram" onerror="ignored()">\n\n</details>'
      )
    ).toMatchObject([
      {
        type: 'details',
        open: false,
        summary: [{ type: 'text', value: 'More' }],
        children: [
          { type: 'paragraph', children: [{ type: 'image', url: 'docs/a.png', alt: 'Diagram' }] }
        ]
      }
    ])
    expect(nodes('<img src="javascript:alert(1)" alt="Diagram">')).toMatchObject([
      {
        type: 'paragraph',
        children: [{ type: 'text', value: 'Diagram' }]
      }
    ])
  })

  it('retains review tables, escaped pipes, and linked attachment labels', () => {
    expect(
      nodes('Name | Result\n:--- | ---:\nBuild \\| docs | [Passed](https://github.com/acme/repo)')
    ).toMatchObject([
      {
        type: 'table',
        align: ['left', 'right'],
        children: [
          { type: 'tableRow' },
          {
            type: 'tableRow',
            children: [
              { type: 'tableCell', children: [{ type: 'text', value: 'Build | docs' }] },
              {
                type: 'tableCell',
                children: [
                  {
                    type: 'link',
                    url: 'https://github.com/acme/repo',
                    children: [{ type: 'text', value: 'Passed' }]
                  }
                ]
              }
            ]
          }
        ]
      }
    ])
  })
})
