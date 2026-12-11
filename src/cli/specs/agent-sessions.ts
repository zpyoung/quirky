import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const AGENT_SESSION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'list'],
    summary: 'List chat and terminal agents with their session IDs',
    usage: 'quirky agent list [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    notes: [
      'Lists chats and terminal agents with a verified Quirky launch on this host.',
      'Pass a session ID to `agent show`, `agent read`, or `agent send`.'
    ],
    examples: ['quirky agent list --json', 'quirky agent list --worktree current']
  },
  {
    path: ['agent', 'show'],
    summary: 'Show an agent by its Quirky session ID',
    usage: 'quirky agent show <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: ['Use a session ID from `quirky agent list` or a `quirky_session_id:` address.'],
    examples: ['quirky agent show claude_0b1c2d3e_4f5a --json']
  },
  {
    path: ['agent', 'read'],
    summary: 'Read chat history or live terminal output by session ID',
    usage: 'quirky agent read <id> [--limit <n>] [--before <cursor> | --cursor <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'limit', 'before', 'cursor'],
    positionalArgs: ['id'],
    notes: [
      'For chats, use --before to page history. For terminal agents, use --cursor to page output from the current verified launch.'
    ],
    examples: ['quirky agent read claude_0b1c2d3e_4f5a --limit 10']
  }
]
