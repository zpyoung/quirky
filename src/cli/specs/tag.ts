import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const TAG_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['tag', 'list'],
    summary: 'List workspace tags and their colors',
    usage: 'quirky tag list [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['tag', 'create'],
    summary: 'Create a workspace tag',
    usage: 'quirky tag create <name> [--color <color>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'color'],
    positionalArgs: ['name'],
    notes: [
      'Colors: red, orange, amber, green, teal, blue, purple, pink. Omit --color for grey.',
      'Creating a tag that already exists succeeds and leaves it unchanged.'
    ],
    examples: ['quirky tag create urgent --color red --json']
  },
  {
    path: ['tag', 'color'],
    summary: 'Set or clear a tag color',
    usage: 'quirky tag color <name> <color|grey> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'color'],
    positionalArgs: ['name', 'color'],
    notes: ['Pass grey to clear the color.'],
    examples: ['quirky tag color urgent red --json', 'quirky tag color urgent grey --json']
  },
  {
    path: ['tag', 'delete'],
    aliases: [['tag', 'rm']],
    summary: 'Delete a tag and remove it from every workspace',
    usage: 'quirky tag delete <name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name'],
    positionalArgs: ['name']
  }
]
