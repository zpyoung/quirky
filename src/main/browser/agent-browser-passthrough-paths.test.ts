import { describe, expect, it } from 'vitest'
import { splitAgentBrowserCommandLine } from './agent-browser-command-line'
import { resolveCallerPassthroughPaths } from './agent-browser-passthrough-paths'

describe('browser exec caller paths', () => {
  it.each([
    [
      ['screenshot', 'shot.png'],
      ['screenshot', '/caller/shot.png']
    ],
    [
      ['screenshot', '#photo.png'],
      ['screenshot', '#photo.png']
    ],
    [
      ['screenshot', '--threshold', '0.2', '#main', '../out.png'],
      ['screenshot', '--threshold', '0.2', '#main', '/out.png']
    ],
    [
      ['pdf', '~/x.pdf'],
      ['pdf', '~/x.pdf']
    ],
    [
      ['download', '@e5', 'f.zip'],
      ['download', '@e5', '/caller/f.zip']
    ],
    [
      ['upload', '@e3', 'a.png', 'b.png'],
      ['upload', '@e3', '/caller/a.png', '/caller/b.png']
    ],
    [
      ['record', 'start', '--contact-sheet-threshold', '0.2', 'v.webm', 'https://x.test'],
      ['record', 'start', '--contact-sheet-threshold', '0.2', '/caller/v.webm', 'https://x.test']
    ],
    [
      ['network', 'har', 'stop', 'c.har'],
      ['network', 'har', 'stop', '/caller/c.har']
    ],
    [
      ['wait', '-d', 'd.bin'],
      ['wait', '-d', '/caller/d.bin']
    ],
    [
      ['fill', '@e1', './not-a-path'],
      ['fill', '@e1', './not-a-path']
    ]
  ])('rewrites only file operands in %j', (args, expected) => {
    expect(resolveCallerPassthroughPaths(args, '/caller')).toEqual(expected)
  })

  it('requotes a changed batch step without changing any unrelated step', () => {
    const args = resolveCallerPassthroughPaths(
      ['batch', `pdf 'a "b".pdf'`, `fill @e1 'x y'`],
      '/caller'
    )
    expect(splitAgentBrowserCommandLine(args[1])).toEqual(['pdf', '/caller/a "b".pdf'])
    expect(args[2]).toBe(`fill @e1 'x y'`)
  })
})
