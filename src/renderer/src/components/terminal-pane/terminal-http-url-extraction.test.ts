import { describe, expect, it } from 'vitest'
import { extractTerminalHttpLinks, TERMINAL_HTTP_URL_REGEX } from './terminal-http-url-extraction'

const urlsIn = (line: string): string[] => extractTerminalHttpLinks(line).map((link) => link.url)

describe('extractTerminalHttpLinks', () => {
  it('stops at a full-width parenthesis instead of swallowing the annotation', () => {
    expect(
      urlsIn('- PR: https://github.com/stablyai/orca/pull/12345（作成済み・マージ待ち）')
    ).toEqual(['https://github.com/stablyai/orca/pull/12345'])
  })

  it('stops at a full-width closing quote', () => {
    expect(urlsIn('詳細は「https://example.com/docs」を参照')).toEqual(['https://example.com/docs'])
  })

  it('stops at an ideographic space', () => {
    expect(urlsIn('PR: https://example.com/a　（全角スペース区切り）')).toEqual([
      'https://example.com/a'
    ])
  })

  it('keeps unencoded CJK letters that are genuinely part of the path', () => {
    // Why: wrapped URLs with Chinese path segments are supported; only punctuation ends a url.
    expect(urlsIn('https://example.com/文档/路径')).toEqual([
      new URL('https://example.com/文档/路径').toString()
    ])
  })

  it('stops at a full-width comma and full stop between a url and prose', () => {
    expect(urlsIn('https://example.com/a、次へ')).toEqual(['https://example.com/a'])
    expect(urlsIn('https://example.com/b。')).toEqual(['https://example.com/b'])
  })

  it('still extracts a plain ascii url and keeps its own punctuation', () => {
    expect(urlsIn('see https://example.com/a_b-c?d=1&e=2#f end')).toEqual([
      'https://example.com/a_b-c?d=1&e=2#f'
    ])
  })

  it('still trims ascii trailing punctuation', () => {
    expect(urlsIn('see https://example.com/a.')).toEqual(['https://example.com/a'])
  })
})

const CASES: [line: string, url: string][] = [
  [
    'https://en.wikipedia.org/wiki/Rust_(programming_language) is',
    'https://en.wikipedia.org/wiki/Rust_(programming_language)'
  ],
  ['see https://example.com/Foo_(bar).', 'https://example.com/Foo_(bar)'],
  ['https://example.com/a_(b)_c?q=(d)#e', 'https://example.com/a_(b)_c?q=(d)#e'],
  ['http://[::1]:3000/a_(b)', 'http://[::1]:3000/a_(b)'],
  ['[a](https://example.com/Foo_(bar))', 'https://example.com/Foo_(bar)'],
  ['https://example.com(note)', 'https://example.com'],
  ['https://example.com/a(b c)', 'https://example.com/a'],
  ['https://x.com/a]b', 'https://x.com/a]b'],
  ['https://x.com/a_(b)]', 'https://x.com/a_(b)']
]

const MARKDOWN_LINK_CASES: [line: string, urls: string[]][] = [
  ['[https://x.com/a](https://x.com/a)', ['https://x.com/a', 'https://x.com/a']],
  ['[https://x.com/a](https://x.com/b)', ['https://x.com/a', 'https://x.com/b']]
]

describe('terminal http url parentheses', () => {
  it.each(CASES)('finds the url in %s', (line, url) => {
    const links = extractTerminalHttpLinks(line)
    expect(links.map((link) => line.slice(link.startIndex, link.endIndex))).toEqual([url])
    expect(TERMINAL_HTTP_URL_REGEX.exec(line)?.[0]).toBe(url)
  })

  it.each(MARKDOWN_LINK_CASES)('splits the markdown link %s', (line, urls) => {
    const links = extractTerminalHttpLinks(line)
    expect(links.map((link) => line.slice(link.startIndex, link.endIndex))).toEqual(urls)
    const globalRegex = new RegExp(TERMINAL_HTTP_URL_REGEX.source, 'giu')
    expect(Array.from(line.matchAll(globalRegex), (match) => match[0])).toEqual(urls)
  })

  it.each(['const prefix = "https://" + host', 'https://. ', 'https://? x', 'https://[ '])(
    'matches no bare scheme in %s',
    (line) => {
      expect(TERMINAL_HTTP_URL_REGEX.exec(line)).toBeNull()
    }
  )
})
