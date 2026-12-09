import { describe, expect, it, vi } from 'vitest'

import { slashCommands, type SlashCommand } from './rich-markdown-slash-commands'
import { filterRichMarkdownSlashCommands } from './rich-markdown-slash-command-filter'

function command(overrides: Partial<SlashCommand>): SlashCommand {
  return {
    id: 'text',
    label: 'Text',
    englishLabel: 'Text',
    aliases: [],
    icon: { kind: 'text', value: 'T' },
    group: 'Basic blocks',
    description: 'Plain text',
    run: vi.fn(),
    ...overrides
  }
}

describe('filterRichMarkdownSlashCommands', () => {
  it('matches labels and aliases', () => {
    const commands = [
      command({ id: 'heading-1', label: 'Heading 1', aliases: ['h1', 'title'] }),
      command({ id: 'table', label: 'Table', aliases: ['grid'] })
    ]

    expect(filterRichMarkdownSlashCommands(commands, 'title').map((entry) => entry.id)).toEqual([
      'heading-1'
    ])
  })

  it('finds a command by its English name when the label is translated', () => {
    const table = slashCommands.find((entry) => entry.id === 'table')!
    const translated = { ...table, label: '테이블' }
    expect(filterRichMarkdownSlashCommands([translated], 'table')).toEqual([translated])
    expect(filterRichMarkdownSlashCommands([translated], '테이블')).toEqual([translated])
  })
})

describe('slashCommands', () => {
  it('sets englishLabel to the label shown in the English UI', () => {
    // Tests run in English, so label is the translate() fallback string.
    for (const command of slashCommands) {
      expect(command.englishLabel).toBe(command.label)
    }
  })
})
