import { describe, expect, it } from 'vitest'
import { splitAgentBrowserCommandLine } from './agent-browser-command-line'

const command = `fill @e1 "" '' 'two words' "a"b`

describe('splitAgentBrowserCommandLine', () => {
  it('keeps empty argv words in their original slots', () => {
    expect(splitAgentBrowserCommandLine(command, { keepEmptyWords: true })).toEqual([
      'fill',
      '@e1',
      '',
      '',
      'two words',
      'ab'
    ])
  })

  it('mirrors agent-browser batch step splitting without the top-level argv option', () => {
    expect(splitAgentBrowserCommandLine(command)).toEqual(['fill', '@e1', 'two words', 'ab'])
  })
})
