import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const NEEDS_YOU_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['needs-you', 'list'],
    summary: 'List what is waiting on you, oldest first',
    usage: 'quirky needs-you list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Read-only. Commands, context and answers are left out; answer in Quirky.']
  }
]
