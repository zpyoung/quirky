import { describe, expect, it } from 'vitest'
import { resolveTerminalOscLinkTarget } from './terminal-osc-link-target'

const file = (pathText: string, line: number | null = null, column: number | null = null) => ({
  kind: 'file',
  fileTap: { pathText, line, column }
})

describe('terminal OSC targets', () => {
  it.each([
    ['https://terminal.invalid', { kind: 'url', url: 'https://terminal.invalid/' }],
    ['file:///tmp/result.json:8:2', file('/tmp/result.json', 8, 2)],
    ['file:///tmp/report%3A8%3A2', file('/tmp/report:8:2')],
    ['file:///tmp/result.json#L12C3-L14C2', file('/tmp/result.json', 12, 3)],
    ['file:///C:/repo/src/app.ts#L4', file('C:/repo/src/app.ts', 4)],
    ['docs/README.md', file('docs/README.md')],
    ['src/a.ts:0', file('src/a.ts')],
    ['src/a.ts:12:0', file('src/a.ts', 12)],
    ['~/notes.md:4:2', file('~/notes.md', 4, 2)],
    ['docs/README.md#L12C3-L14C2', file('docs/README.md', 12, 3)],
    ['mailto:team@terminal.invalid', null],
    ['custom.scheme://terminal.invalid/file.ts', null],
    ['https://[bad', null],
    ['file://other.invalid/tmp/result.json', null],
    ['file://127.0.0.1/tmp/result.json', null],
    ['file://[::1]/tmp/result.json', null],
    ['src/', null]
  ] as const)('classifies %s without opening it', (uri, expected) => {
    expect(resolveTerminalOscLinkTarget(uri)).toEqual(expected)
  })
})
