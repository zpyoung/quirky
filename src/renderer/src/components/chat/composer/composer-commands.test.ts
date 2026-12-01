import { describe, expect, it } from 'vitest'
import { brainstormIdeaFrom, composerCommandsFor, parsePickerCommand } from './composer-commands'
import { slashSuggestions } from './SuggestionList'

describe('composerCommandsFor', () => {
  it('lists compact and clear as host commands ahead of the agent commands', () => {
    const commands = composerCommandsFor({
      conversationCommands: ['clear', 'compact'],
      sessionCommands: [
        { name: 'review', kind: 'skill', description: 'Review a diff' },
        { name: 'compact', kind: 'command' }
      ]
    })
    expect(commands.map((command) => [command.name, command.kind])).toEqual([
      ['clear', 'host'],
      ['compact', 'host'],
      ['review', 'skill']
    ])
  })
})

describe('slashSuggestions', () => {
  const commands = composerCommandsFor({
    conversationCommands: ['clear', 'compact'],
    sessionCommands: [{ name: 'review', kind: 'skill' }]
  })

  it('routes compact through the host and sends agent commands as text', () => {
    const rows = slashSuggestions(commands, '', new Set())
    expect(rows.find((row) => row.label === '/compact')?.source).toBe('host')
    expect(rows.find((row) => row.label === '/review')?.source).toBe('agent')
  })

  it('narrows the list by what was typed after the slash', () => {
    expect(slashSuggestions(commands, 'comp', new Set()).map((row) => row.label)).toEqual([
      '/compact'
    ])
  })

  it('offers the composer’s own commands only where they can act', () => {
    expect(slashSuggestions(commands, 'mode', new Set()).map((row) => row.label)).toEqual([])
    expect(slashSuggestions(commands, 'mode', new Set(['mode'])).map((row) => row.source)).toEqual([
      'local'
    ])
  })

  it('has no /plan command because plan is a mode', () => {
    expect(
      slashSuggestions(commands, 'plan', new Set(['model', 'effort', 'mode', 'stop']))
    ).toEqual([])
  })
})

describe('parsePickerCommand', () => {
  it.each([
    ['/model', 'model', null],
    ['  /effort  ', 'effort', null],
    ['/mode plan', 'mode', 'plan'],
    ['/model Sonnet 5.5', 'model', 'Sonnet 5.5']
  ])('reads %j as a picker command', (text, command, argument) => {
    expect(parsePickerCommand(text)).toEqual({ command, argument })
  })

  it.each(['/modelx', '/plan', 'say /model', '/model sonnet\nand more', 'model'])(
    'leaves %j to be sent as a message',
    (text) => {
      expect(parsePickerCommand(text)).toBeNull()
    }
  )
})

describe('/brainstorm', () => {
  it('is a host row that fills its text in, and only where the host serves brainstorms', () => {
    const without = composerCommandsFor({ conversationCommands: ['clear'] })
    expect(without.some((command) => command.name === 'brainstorm')).toBe(false)
    const commands = composerCommandsFor({ conversationCommands: ['clear'], brainstorm: true })
    const rows = slashSuggestions(commands, 'brain', new Set())
    expect(rows.map((row) => [row.label, row.source, row.tag])).toEqual([
      ['/brainstorm <idea>', 'host', 'fills in']
    ])
    expect(commands.find((command) => command.name === 'brainstorm')?.insertText).toBe(
      '/brainstorm '
    )
  })

  it('takes the idea after the command, or the first message of a new brainstorm chat', () => {
    expect(brainstormIdeaFrom('/brainstorm CSV export ', false)).toBe('CSV export')
    expect(brainstormIdeaFrom('/brainstorm ', false)).toBeNull()
    expect(brainstormIdeaFrom('why not Parquet?', false)).toBeNull()
    expect(brainstormIdeaFrom('CSV export', true)).toBe('CSV export')
    expect(brainstormIdeaFrom('/brainstorm CSV export', true)).toBe('CSV export')
  })
})
