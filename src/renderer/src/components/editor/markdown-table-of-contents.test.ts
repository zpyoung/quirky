import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseMarkdownPreviewDocument } from './markdown-preview-document-tree'
import {
  buildMarkdownTableOfContents,
  stripInlineMarkdownForToc,
  type MarkdownTocItem
} from './markdown-table-of-contents'

function tocIds(items: MarkdownTocItem[]): string[] {
  return items.flatMap((item) => [item.id, ...tocIds(item.children)])
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('markdown table of contents', () => {
  it('builds a nested h1-h5 outline', () => {
    const toc = buildMarkdownTableOfContents(
      '# Intro\n\n## Setup\n\n### Install\n\n#### Configure\n\n##### Options\n\n## Usage'
    )

    expect(toc).toEqual([
      {
        id: 'intro',
        level: 1,
        title: 'Intro',
        children: [
          {
            id: 'setup',
            level: 2,
            title: 'Setup',
            children: [
              {
                id: 'install',
                level: 3,
                title: 'Install',
                children: [
                  {
                    id: 'configure',
                    level: 4,
                    title: 'Configure',
                    children: [
                      {
                        id: 'options',
                        level: 5,
                        title: 'Options',
                        children: []
                      }
                    ]
                  }
                ]
              }
            ]
          },
          {
            id: 'usage',
            level: 2,
            title: 'Usage',
            children: []
          }
        ]
      }
    ])
  })

  it('skips front matter and unsupported heading depths', () => {
    const toc = buildMarkdownTableOfContents('---\ntitle: Doc\n---\n# Visible\n###### Hidden')

    expect(toc.map((item) => item.title)).toEqual(['Visible'])
  })

  it('skips headings inside fenced code blocks', () => {
    const toc = buildMarkdownTableOfContents('# Install\n\n```sh\n# not a heading\n```\n\n## Real')

    expect(toc[0].children.map((item) => item.title)).toEqual(['Real'])
  })

  it('includes rendered markdown heading forms', () => {
    const toc = buildMarkdownTableOfContents(
      '# Intro\n\n  ## Indented\n\nSetext *Title*\n---\n\n### https://example.com'
    )

    expect(toc[0].children).toEqual([
      {
        id: 'indented',
        level: 2,
        title: 'Indented',
        children: []
      },
      {
        id: 'setext-title',
        level: 2,
        title: 'Setext Title',
        children: [
          {
            id: 'httpsexamplecom',
            level: 3,
            title: 'https://example.com',
            children: []
          }
        ]
      }
    ])
  })

  it('extracts emphasized headings next to Korean text', () => {
    const toc = buildMarkdownTableOfContents('# **"이런"**것은 강조됩니다')

    expect(toc[0]).toMatchObject({
      id: '이런것은-강조됩니다',
      title: '"이런"것은 강조됩니다'
    })
  })

  it('uses GitHub-compatible duplicate slugs', () => {
    const toc = buildMarkdownTableOfContents('# Repeat\n# Repeat')

    expect(toc.map((item) => item.id)).toEqual(['repeat', 'repeat-1'])
  })

  it('keeps single and double arrow entities distinct in heading labels', () => {
    expect(stripInlineMarkdownForToc('&lArr; &larr; &rarr; &rArr;')).toBe('⇐ ← → ⇒')
  })

  it('decodes HTML entities before slugging headings', () => {
    const toc = buildMarkdownTableOfContents('# A &amp; B')

    expect(toc[0]).toMatchObject({
      id: 'a--b',
      title: 'A & B'
    })
  })

  it('strips inline markdown from labels', () => {
    expect(stripInlineMarkdownForToc('Use **bold** [links](./x) and [[docs|Docs]]')).toBe(
      'Use bold links and Docs'
    )
  })

  it('folds large pasted heading whitespace without global whitespace replacement', () => {
    const replaceSpy = vi.spyOn(String.prototype, 'replace')
    const toc = buildMarkdownTableOfContents(`# ${'Large   heading\ttext '.repeat(120)}`)

    expect(toc[0].title).toContain('Large heading text Large heading text')
    const usedWhitespaceReplace = replaceSpy.mock.calls.some(
      ([pattern]) => pattern instanceof RegExp && pattern.source === '\\s+'
    )
    expect(usedWhitespaceReplace).toBe(false)
  })
})

it.each([
  [
    'keeps repeated spaces in the id',
    '## Build status\n\n## Build  status',
    ['build-status', 'build--status']
  ],
  ['counts h6 headings toward duplicate suffixes', '## A\n\n###### A\n\n## A', ['a', 'a-2']],
  ['turns code span newlines into spaces', 'x `a\nb` y\n===', ['x-a-b-y']]
])('%s', (_behavior, markdown, expectedIds) => {
  expect(tocIds(buildMarkdownTableOfContents(markdown))).toEqual(expectedIds)
})

it('keeps TOML front matter comments out of the preview headings and slugs', () => {
  const markdown = '+++\n# Real heading\ntitle = "Hello"\n+++\n\n# Real heading\n\nBody text.\n'
  const { document } = parseMarkdownPreviewDocument(markdown)

  expect(document.blocks).toHaveLength(2)
  expect(tocIds(document.toc)).toEqual(['real-heading'])
  expect(tocIds(buildMarkdownTableOfContents(markdown))).toEqual(['real-heading'])
})
