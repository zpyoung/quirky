import { describe, expect, it } from 'vitest'
import {
  TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES,
  columnForTerminalFileLinkTap
} from '../../../src/shared/terminal-file-link-conformance'
import { findPrintedTerminalLink } from './document/printed-terminal-links'

function printedRows(text: string[]) {
  const rows = text.map((line, index) => ({
    isWrapped: index > 0,
    length: line.length,
    translateToString: () => line
  }))
  return { getLine: (index: number) => rows[index] }
}

describe('mobile printed terminal links', () => {
  it.each(TERMINAL_FILE_LINK_TAP_CONFORMANCE_CASES)(
    'finds the desktop file reading under the tap: $name',
    (testCase) => {
      const link = findPrintedTerminalLink(
        printedRows([testCase.lineText]),
        { x: columnForTerminalFileLinkTap(testCase) + 1, y: 1 },
        testCase.lineText.length
      )
      if (testCase.expected) {
        expect(link).toMatchObject({
          kind: 'files',
          candidates: expect.arrayContaining([testCase.expected])
        })
      } else {
        expect(link?.kind).not.toBe('files')
      }
    }
  )

  it('reads a soft-wrapped URL without trailing punctuation', () => {
    const link = findPrintedTerminalLink(
      printedRows(['https://exam', 'ple.com.']),
      { x: 3, y: 2 },
      12
    )
    expect(link).toEqual({ kind: 'url', url: new URL('https://example.com').href })
  })

  it('does not treat the surrounding prose as a URL', () => {
    const link = findPrintedTerminalLink(
      printedRows(['see https://example.com/path for details']),
      { x: 2, y: 1 },
      80
    )
    expect(link).toBeNull()
  })

  it('does not open the CJK punctuation around a printed terminal URL', () => {
    const url = 'https://example.com/wiki/ジョン・スミス'
    const line = `（${url}）。`
    const buffer = printedRows([line])
    expect(findPrintedTerminalLink(buffer, { x: 2, y: 1 }, line.length)).toEqual({
      kind: 'url',
      url: new URL(url).href
    })
    expect(findPrintedTerminalLink(buffer, { x: url.length + 2, y: 1 }, line.length)).toBeNull()
  })
})
