import { describe, expect, it } from 'vitest'
import {
  TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES,
  columnForTerminalFileLinkTap
} from '../../../src/shared/terminal-file-link-conformance'
import { matchFilePathAtColumn as documentMatchFilePathAtColumn } from './document/path-tap'
import { matchFilePathAtColumn, parsePathWithOptionalLineColumn } from './terminal-path-tap'

const found = (pathText: string, line: number | null = null, column: number | null = null) => ({
  pathText,
  line,
  column
})

describe('parsePathWithOptionalLineColumn', () => {
  it('splits trailing :line:col suffixes', () => {
    expect(parsePathWithOptionalLineColumn('src/a.ts')).toEqual(found('src/a.ts'))
    expect(parsePathWithOptionalLineColumn('src/a.ts:42')).toEqual(found('src/a.ts', 42))
    expect(parsePathWithOptionalLineColumn('src/a.ts:42:7')).toEqual(found('src/a.ts', 42, 7))
  })

  it('rejects directory-only paths and drops a zero line or column', () => {
    expect(parsePathWithOptionalLineColumn('src/')).toBeNull()
    expect(parsePathWithOptionalLineColumn('src/a.ts:0')).toEqual(found('src/a.ts'))
    expect(parsePathWithOptionalLineColumn('src/a.ts:12:0')).toEqual(found('src/a.ts', 12))
  })
})

describe.each([
  ['matchFilePathAtColumn', matchFilePathAtColumn],
  // The document carries its own copy of the matcher.
  ['injected matchFilePathAtColumn', documentMatchFilePathAtColumn]
])('%s conformance', (_name, matcher) => {
  it.each(TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES)(
    'matches shared terminal file-link tap case: $name',
    (testCase) => {
      expect(matcher(testCase.lineText, columnForTerminalFileLinkTap(testCase))).toEqual(
        testCase.expected
      )
    }
  )
})

describe('matchFilePathAtColumn', () => {
  // Returns the match under the first occurrence of `needle` in `line`.
  const tapOn = (line: string, needle: string) => matchFilePathAtColumn(line, line.indexOf(needle))

  it.each([
    [
      'an absolute path under the tap',
      'created /tmp/out/report.html for you',
      'report',
      '/tmp/out/report.html'
    ],
    ['a tilde path', 'wrote ~/Documents/notes.md', 'notes', '~/Documents/notes.md'],
    [
      'a path whose directory name contains a space',
      '/Users/me/My Project/readme.md done',
      'readme',
      '/Users/me/My Project/readme.md'
    ],
    ['a path inside punctuation', 'open (src/a.ts) now', 'a.ts', 'src/a.ts'],
    // Agents commonly print a bare filename; the host existence check rejects non-files.
    ['a bare filename with an extension', '• Here you go: README.md', 'README', 'README.md']
  ])('matches %s', (_name, line, needle, pathText) => {
    expect(tapOn(line, needle)?.pathText).toBe(pathText)
  })

  it('matches a relative path and parses line:col', () => {
    expect(tapOn('see src/components/Button.tsx:12:7 here', 'Button')).toEqual(
      found('src/components/Button.tsx', 12, 7)
    )
  })

  it('matches a spaced path with line and column suffixes', () => {
    expect(tapOn('wrote /tmp/quirky report/result.json:12:3 for you', 'result')).toEqual(
      found('/tmp/quirky report/result.json', 12, 3)
    )
  })

  it('matches a spaced path when an earlier directory segment contains a dot', () => {
    const line = 'wrote /tmp/v1.2 reports/result.json for you'
    for (const needle of ['v1.2', 'reports', 'result']) {
      expect(tapOn(line, needle)).toEqual(found('/tmp/v1.2 reports/result.json'))
    }
  })

  it('matches a path whose final filename contains a space', () => {
    const line = 'wrote /tmp/final report.json for you'
    for (const needle of ['final', 'report']) {
      expect(tapOn(line, needle)).toEqual(found('/tmp/final report.json'))
    }
  })

  it('does not merge two spaced path candidates through prose', () => {
    const line = 'see /tmp/a.txt and /tmp/b.txt done'
    expect(tapOn(line, 'a.txt')).toEqual(found('/tmp/a.txt'))
    expect(tapOn(line, 'b.txt')).toEqual(found('/tmp/b.txt'))
  })

  it.each([
    ['is not on a path', 'just some prose with no path here', 'prose'],
    ['is on a plain word without an extension', '• Here you go: README.md', 'Here']
  ])('returns null when the tap %s', (_name, line, needle) => {
    expect(tapOn(line, needle)).toBeNull()
  })

  it('returns null when the tap is left of the path span', () => {
    expect(matchFilePathAtColumn('prefix /tmp/x.ts', 0)).toBeNull()
  })

  it('returns null when the tap is immediately after the path span', () => {
    const line = 'prefix /tmp/x.ts next'
    expect(matchFilePathAtColumn(line, line.indexOf(' next'))).toBeNull()
  })
})
