import { marked } from 'marked'
import { getMarkdownFenceRanges } from './markdown-fence-scanner'
import { describe, expect, it } from 'vitest'

describe('Markdown fence boundaries', () => {
  it('rejects backticks in a backtick fence info string', () => {
    expect(getMarkdownFenceRanges('```bad`info\ntext')).toEqual([])
    expect(getMarkdownFenceRanges('~~~bad`info\ntext\n~~~')).toEqual([[0, 20]])
  })

  it('accepts CR-only fence lines', () => {
    expect(getMarkdownFenceRanges('```\rcode\r```\rafter')).toEqual([[0, 13]])
  })
})

it.each(['```~~~', '``` ~', '```\t', '      ```'])(
  'matches the parser on the closer %j',
  (closer) => {
    const source = `\`\`\`\ncode\n${closer}\n<div>after</div>\n`
    const code = marked.lexer(source)[0]
    expect(code.type).toBe('code')
    expect(getMarkdownFenceRanges(source)).toEqual([[0, code.raw.length]])
  }
)
