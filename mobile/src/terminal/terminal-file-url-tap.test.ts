import { describe, expect, it } from 'vitest'
import type { TappedFilePath } from './terminal-path-tap'
import { resolveTerminalOscFileTap, resolveTerminalFileUrlTap } from './terminal-file-url-tap'

type FileTapResolverCase = {
  name: string
  uri: string
  expected: TappedFilePath | null
}

const FILE_URL_TAP_CASES: FileTapResolverCase[] = [
  {
    name: 'plain file URL',
    uri: 'file:///tmp/result.json',
    expected: { pathText: '/tmp/result.json', line: null, column: null }
  },
  {
    name: 'hash line and column',
    uri: 'file:///tmp/result.json#L12C3',
    expected: { pathText: '/tmp/result.json', line: 12, column: 3 }
  },
  {
    name: 'trailing line and column suffix',
    uri: 'file:///tmp/result.json:8:2',
    expected: { pathText: '/tmp/result.json', line: 8, column: 2 }
  },
  {
    name: 'percent-encoded colon suffix stays in the path',
    uri: 'file:///tmp/report%3A8%3A2',
    expected: { pathText: '/tmp/report:8:2', line: null, column: null }
  },
  {
    name: 'Windows drive path with hash line',
    uri: 'file:///C:/repo/src/app.ts#L4',
    expected: { pathText: 'C:/repo/src/app.ts', line: 4, column: null }
  },
  {
    name: 'host-qualified POSIX authority is preserved',
    uri: 'file://remote-host/tmp/result.json#L12',
    expected: { pathText: '//remote-host/tmp/result.json', line: 12, column: null }
  },
  {
    name: 'bracketed IPv6 loopback is local',
    uri: 'file://[::1]/tmp/result.json#L12',
    expected: { pathText: '/tmp/result.json', line: 12, column: null }
  },
  {
    name: 'IPv4 loopback is local',
    uri: 'file://127.0.0.1/tmp/result.json#L12',
    expected: { pathText: '/tmp/result.json', line: 12, column: null }
  },
  {
    name: 'UNC authority is preserved',
    uri: 'file://server/share/repo/app.ts#L12',
    expected: { pathText: '//server/share/repo/app.ts', line: 12, column: null }
  },
  {
    name: 'non-file scheme is rejected',
    uri: 'https://example.com/result.json',
    expected: null
  }
]

const OSC_FILE_TAP_CASES: FileTapResolverCase[] = [
  {
    name: 'relative path',
    uri: 'docs/README.md',
    expected: { pathText: 'docs/README.md', line: null, column: null }
  },
  {
    name: 'tilde path with line and column',
    uri: '~/notes.md:4:2',
    expected: { pathText: '~/notes.md', line: 4, column: 2 }
  },
  {
    name: 'mailto target is rejected',
    uri: 'mailto:team@example.com',
    expected: null
  }
]

describe('terminal file tap resolvers', () => {
  it.each(FILE_URL_TAP_CASES)('resolves file URL: $name', ({ uri, expected }) => {
    expect(resolveTerminalFileUrlTap(uri)).toEqual(expected)
  })

  it.each(OSC_FILE_TAP_CASES)('resolves OSC target: $name', ({ uri, expected }) => {
    expect(resolveTerminalOscFileTap(uri)).toEqual(expected)
  })

  it.each(FILE_URL_TAP_CASES)('OSC resolver accepts file URL: $name', ({ uri, expected }) => {
    if (expected === null) {
      return
    }
    expect(resolveTerminalOscFileTap(uri)).toEqual(expected)
  })
})
