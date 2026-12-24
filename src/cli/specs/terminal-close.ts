import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const TERMINAL_CLOSE_COMMAND_SPEC: CommandSpec = {
  path: ['terminal', 'close'],
  destructive: true,
  summary: 'Close one terminal, its whole tab, or every terminal in a workspace',
  usage:
    'quirky terminal close ([--terminal <handle>] [--tab] | --worktree <selector> --all) [--acknowledge-plugin-sessions] [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'terminal',
    'tab',
    'worktree',
    'all',
    'acknowledge-plugin-sessions'
  ],
  booleanFlags: ['acknowledge-plugin-sessions'],
  notes: [
    'Without --all, closes one terminal pane/session; add --tab to close its whole tab.',
    'With --worktree <selector> --all, stops every terminal process owned by that workspace and durably removes its terminal tabs, layouts, and resume records.',
    'Use workspace Sleep when the terminals and agent sessions should resume later.',
    'Plugin launch ownership appears in terminal list. Keep agents that still belong to an open plugin conversation, such as a group chat, and name them in your summary.',
    'Use --acknowledge-plugin-sessions only after checking that the plugin-launched agents can be closed. Without it, the host refuses to disconnect a running plugin agent.'
  ],
  examples: [
    'quirky terminal close --terminal term_abc123',
    'quirky terminal close --terminal term_abc123 --tab --json',
    'quirky terminal close --worktree active --all --json'
  ]
}
