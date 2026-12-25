import { describe, expect, it } from 'vitest'
import {
  extractFrontMatter,
  frontMatterRichEditing,
  markdownFrontMatterInner,
  prependFrontMatter
} from './markdown-frontmatter'

describe('extractFrontMatter', () => {
  it('extracts YAML front-matter delimited by ---', () => {
    const content = '---\ntitle: Hello\ntags: [a, b]\n---\n# Body\n'
    const result = extractFrontMatter(content)
    expect(result).not.toBeNull()
    expect(result!.raw).toBe('---\ntitle: Hello\ntags: [a, b]\n---\n')
    expect(result!.body).toBe('# Body\n')
  })

  it('extracts TOML front-matter delimited by +++', () => {
    const content = '+++\ntitle = "Hello"\n+++\nBody\n'
    const result = extractFrontMatter(content)
    expect(result).not.toBeNull()
    expect(result!.raw).toBe('+++\ntitle = "Hello"\n+++\n')
    expect(result!.body).toBe('Body\n')
  })

  it('returns null when there is no front-matter', () => {
    expect(extractFrontMatter('# Just a heading\n')).toBeNull()
    expect(extractFrontMatter('')).toBeNull()
  })

  it('does not match --- in the middle of the document', () => {
    const content = '# Title\n\n---\nkey: val\n---\n'
    expect(extractFrontMatter(content)).toBeNull()
  })

  it('handles front-matter with no body', () => {
    const content = '---\ntitle: Hello\n---\n'
    const result = extractFrontMatter(content)
    expect(result).not.toBeNull()
    expect(result!.body).toBe('')
  })

  it('handles CRLF line endings', () => {
    const content = '---\r\ntitle: Hello\r\n---\r\n# Body\r\n'
    const result = extractFrontMatter(content)
    expect(result).not.toBeNull()
    expect(result!.body).toBe('# Body\r\n')
  })

  it('handles empty front-matter block', () => {
    const content = '---\n\n---\n# Body\n'
    const result = extractFrontMatter(content)
    expect(result).not.toBeNull()
    expect(result!.raw).toBe('---\n\n---\n')
    expect(result!.body).toBe('# Body\n')
  })

  it('handles empty front-matter block without a blank line', () => {
    const content = '---\n---\n# Body\n'
    const result = extractFrontMatter(content)
    expect(result).not.toBeNull()
    expect(result!.raw).toBe('---\n---\n')
    expect(result!.body).toBe('# Body\n')
  })

  it('handles empty TOML front-matter block without a blank line', () => {
    const content = '+++\n+++\nBody\n'
    const result = extractFrontMatter(content)
    expect(result).not.toBeNull()
    expect(result!.raw).toBe('+++\n+++\n')
    expect(result!.body).toBe('Body\n')
  })

  it('does not treat same-line delimiter text as a closing delimiter', () => {
    expect(extractFrontMatter('---\ntitle: Hello---\n# Body\n')).toBeNull()
  })
})

describe('prependFrontMatter', () => {
  it('reassembles front-matter and body', () => {
    const raw = '---\ntitle: Hello\n---\n'
    const body = '# Body\n'
    expect(prependFrontMatter(raw, body)).toBe('---\ntitle: Hello\n---\n# Body\n')
  })

  it('adds trailing newline to raw if missing', () => {
    const raw = '---\ntitle: Hello\n---'
    const body = '# Body\n'
    expect(prependFrontMatter(raw, body)).toBe('---\ntitle: Hello\n---\n# Body\n')
  })

  it('round-trips with extractFrontMatter', () => {
    const original = '---\ntitle: Hello\ntags: [a, b]\n---\n# Body\n\nParagraph.\n'
    const fm = extractFrontMatter(original)
    expect(fm).not.toBeNull()
    expect(prependFrontMatter(fm!.raw, fm!.body)).toBe(original)
  })
})

it('keeps a UTF-8 BOM and CRLF front matter intact when the document body is edited', () => {
  const raw = '\uFEFF---\r\ntitle: Report\r\n---\r\n'
  const frontMatter = extractFrontMatter(`${raw}# Draft\r\n`)

  expect(frontMatter).toEqual({ raw, body: '# Draft\r\n' })
  expect(markdownFrontMatterInner(frontMatter)).toBe('title: Report')
  expect(frontMatterRichEditing(frontMatter!).join('# Final\n')).toBe(`${raw}# Final\r\n`)
})

it('writes lines added in the rich editor with the CRLF of the front matter', () => {
  const raw = '---\r\ntitle: Notes\r\n---\r\n'
  // The rich editor serializes in LF when the body gives it no line ending to follow.
  const edited = '# Notes\n\nSecond line'
  const oneLine = frontMatterRichEditing(extractFrontMatter(`${raw}# Notes`)!)
  expect(oneLine.join(edited)).toBe(`${raw}# Notes\r\n\r\nSecond line`)
  // The saved body comes back to the editor as the text it wrote, so no reload follows.
  expect(frontMatterRichEditing(extractFrontMatter(oneLine.join(edited))!).body).toBe(edited)

  const noNewline = frontMatterRichEditing(extractFrontMatter('---\r\ntitle: Notes\r\n---')!)
  expect(noNewline.join(edited)).toBe(`${raw}# Notes\r\n\r\nSecond line`)
})

it('keeps the CRLF decision for a mostly CRLF body after an edit, so the editor does not reload', () => {
  const raw = '---\r\ntitle: Notes\r\n---\r\n'
  const mixed = frontMatterRichEditing(extractFrontMatter(`${raw}# Notes\r\n\r\nFirst\n`)!)
  expect(mixed.body).toBe('# Notes\n\nFirst\n')
  const edited = '# Notes\n\nFirst\n\nSecond\n'
  expect(mixed.join(edited)).toBe(`${raw}# Notes\r\n\r\nFirst\r\n\r\nSecond\r\n`)
  expect(frontMatterRichEditing(extractFrontMatter(mixed.join(edited))!).body).toBe(edited)
})

it('saves an unedited mostly CRLF body with its original bytes', () => {
  const original = '---\r\ntitle: Notes\r\n---\r\n# Notes\r\n\r\nFirst\nSecond\r\n'
  const editing = frontMatterRichEditing(extractFrontMatter(original)!)
  expect(editing.join(editing.body)).toBe(original)
})
