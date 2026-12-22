import { describe, expect, it } from 'vitest'
import type { TappedFilePath } from './terminal-path-tap'
import {
  resolveTerminalFileUrlTap as documentResolveTerminalFileUrlTap,
  resolveTerminalOscFileTap as documentResolveTerminalOscFileTap
} from './document/osc-link-tap'
import {
  TERMINAL_HTTP_URL_MAX_LENGTH,
  findFileUrlAtColumn,
  findUrlAtColumn,
  resolveTerminalOscFileTap,
  resolveTerminalFileUrlTap
} from './terminal-webview-url-tap'

it('does not open punctuation or prose next to a terminal URL', () => {
  const url = 'https://example.com/wiki/ジョン・スミス'
  const line = `（${url}）。`
  expect(findUrlAtColumn(line, 1)).toBe(url)
  expect(findUrlAtColumn(line, url.length + 1)).toBeNull()
})

const at = (pathText: string, line: number | null = null, column: number | null = null) => ({
  pathText,
  line,
  column
})

type FileTapResolverCase = [name: string, uri: string, expected: TappedFilePath | null]

const FILE_URL_TAP_CASES: FileTapResolverCase[] = [
  ['plain file URL', 'file:///tmp/result.json', at('/tmp/result.json')],
  ['hash line and column', 'file:///tmp/result.json#L12C3', at('/tmp/result.json', 12, 3)],
  ['trailing line and column suffix', 'file:///tmp/result.json:8:2', at('/tmp/result.json', 8, 2)],
  [
    'percent-encoded colon suffix stays in the path',
    'file:///tmp/report%3A8%3A2',
    at('/tmp/report:8:2')
  ],
  [
    'Windows drive path with hash line',
    'file:///C:/repo/src/app.ts#L4',
    at('C:/repo/src/app.ts', 4)
  ],
  [
    'host-qualified POSIX authority is preserved',
    'file://remote-host/tmp/result.json#L12',
    at('//remote-host/tmp/result.json', 12)
  ],
  [
    'bracketed IPv6 loopback is local',
    'file://[::1]/tmp/result.json#L12',
    at('/tmp/result.json', 12)
  ],
  ['IPv4 loopback is local', 'file://127.0.0.1/tmp/result.json#L12', at('/tmp/result.json', 12)],
  [
    'UNC authority is preserved',
    'file://server/share/repo/app.ts#L12',
    at('//server/share/repo/app.ts', 12)
  ],
  ['non-file scheme is rejected', 'https://example.com/result.json', null]
]

const OSC_FILE_TAP_CASES: FileTapResolverCase[] = [
  ['relative path', 'docs/README.md', at('docs/README.md')],
  ['tilde path with line and column', '~/notes.md:4:2', at('~/notes.md', 4, 2)],
  ['mailto target is rejected', 'mailto:team@example.com', null]
]

describe.each([
  ['module', { resolveTerminalFileUrlTap, resolveTerminalOscFileTap }],
  // The document carries its own copy, run against the same cases so the two cannot drift.
  [
    'injected',
    {
      resolveTerminalFileUrlTap: documentResolveTerminalFileUrlTap,
      resolveTerminalOscFileTap: documentResolveTerminalOscFileTap
    }
  ]
] as const)('terminal file tap resolvers (%s)', (_variant, resolvers) => {
  it.each(FILE_URL_TAP_CASES)('resolves file URL: %s', (_name, uri, expected) => {
    expect(resolvers.resolveTerminalFileUrlTap(uri)).toEqual(expected)
  })

  it.each(OSC_FILE_TAP_CASES)('resolves OSC target: %s', (_name, uri, expected) => {
    expect(resolvers.resolveTerminalOscFileTap(uri)).toEqual(expected)
  })

  it.each(FILE_URL_TAP_CASES)('OSC resolver accepts file URL: %s', (_name, uri, expected) => {
    if (expected === null) {
      return
    }
    expect(resolvers.resolveTerminalOscFileTap(uri)).toEqual(expected)
  })
})

describe('findUrlAtColumn', () => {
  it('returns the URL when the tapped column falls inside it', () => {
    const line = 'see https://example.com/path for details'
    const start = line.indexOf('https')

    expect(findUrlAtColumn(line, start)).toBe('https://example.com/path')
    expect(findUrlAtColumn(line, start + 5)).toBe('https://example.com/path')
    expect(findUrlAtColumn(line, line.indexOf(' for') - 1)).toBe('https://example.com/path')
  })

  it('returns null when the tap lands on surrounding text or whitespace', () => {
    const line = 'see https://example.com/path for details'

    expect(findUrlAtColumn(line, 0)).toBeNull()
    expect(findUrlAtColumn(line, line.indexOf('https') - 1)).toBeNull()
    expect(findUrlAtColumn(line, line.indexOf('for'))).toBeNull()
  })

  it('resolves the correct URL when several appear on one line', () => {
    const line = 'http://a.test/one  https://b.test/two'

    expect(findUrlAtColumn(line, line.indexOf('a.test'))).toBe('http://a.test/one')
    expect(findUrlAtColumn(line, line.indexOf('b.test'))).toBe('https://b.test/two')
    expect(findUrlAtColumn(line, line.indexOf('  '))).toBeNull()
  })

  it('excludes trailing punctuation from the matched URL', () => {
    const line = 'visit https://example.com.'

    expect(findUrlAtColumn(line, line.indexOf('example'))).toBe('https://example.com')
    expect(findUrlAtColumn(line, line.length - 1)).toBeNull()
  })

  it('only matches http(s) schemes', () => {
    const line = 'ftp://example.com/file and file:///etc/hosts'

    expect(findUrlAtColumn(line, line.indexOf('example'))).toBeNull()
    expect(findUrlAtColumn(line, line.indexOf('etc'))).toBeNull()
  })

  it('finds file URLs separately so taps route to file opens', () => {
    const line = 'open file:///tmp/result.json#L12C3 please'

    expect(findFileUrlAtColumn(line, line.indexOf('result'))).toBe('file:///tmp/result.json#L12C3')
    expect(findFileUrlAtColumn(line, 0)).toBeNull()
  })

  it('matches desktop URL boundary and length guards', () => {
    expect(findUrlAtColumn('prefixhttps://example.com/path', 'prefix'.length)).toBeNull()
    expect(findUrlAtColumn('prefix https://example.com/path', 'prefix '.length)).toBe(
      'https://example.com/path'
    )

    const overlongUrl = `https://example.com/${'a'.repeat(TERMINAL_HTTP_URL_MAX_LENGTH)}`
    expect(findUrlAtColumn(overlongUrl, 0)).toBeNull()
  })
})
