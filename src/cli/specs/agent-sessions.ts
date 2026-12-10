import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const AGENT_SESSION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'list'],
    summary: 'List chat agents with their session IDs',
    usage: 'quirky agent list [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    notes: [
      'Lists the chat sessions on this host, the same rows as `quirky chat list`; use each session id with `agent show` and `agent read`.',
      'For chat and terminal delivery, use the Quirky session address with `agent send`. Use `quirky terminal list` to find terminal agents.'
    ],
    examples: ['quirky agent list --json', 'quirky agent list --worktree current']
  },
  {
    path: ['agent', 'show'],
    summary: 'Show a chat agent by its session ID',
    usage: 'quirky agent show <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: ['<id> is a chat session id from `quirky agent list`.'],
    examples: ['quirky agent show claude_0b1c2d3e_4f5a --json']
  },
  {
    path: ['agent', 'read'],
    summary: 'Read what a chat agent said, by its session ID',
    usage: 'quirky agent read <id> [--limit <n>] [--before <cursor>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'limit', 'before'],
    positionalArgs: ['id'],
    notes: ['Same output as `quirky chat history <id>`: newest page first, --limit at most 200.'],
    examples: ['quirky agent read claude_0b1c2d3e_4f5a --limit 10']
  }
]
