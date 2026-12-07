import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

const AVATAR_NOTE =
  'Read-only. The avatar runs on your desktop host; another host answers that it has no avatar.'

export const AVATAR_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['avatar', 'state'],
    summary: 'Show whether the avatar is running and the items that need you',
    usage: 'quirky avatar state [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [AVATAR_NOTE]
  },
  {
    path: ['avatar', 'log'],
    summary: "Show the avatar's log: its actions, refusals, passes and your actions",
    usage: 'quirky avatar log [--since <epoch-ms>] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'since', 'limit'],
    notes: [AVATAR_NOTE, 'Newest last. --limit is at most 500.']
  },
  {
    path: ['avatar', 'rules'],
    summary: "List the avatar's rules and each workstream's standing rules",
    usage: 'quirky avatar rules [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [AVATAR_NOTE]
  }
]
