import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const AGENT_SESSION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'list'],
    summary: 'List chat agents with their session IDs',
    usage: 'quirky agent list [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    notes: [
      'Lists the chat sessions on this host, the same rows as `quirky chat list`; each id is what `agent show`, `agent read` and `agent send` take.',
      'Terminal agents have no session ID here: use `quirky chat handles` to find them and `quirky terminal read|send|wait` to drive them.'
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
  },
  {
    path: ['agent', 'send'],
    summary: 'Send a message to a chat agent by its session ID',
    usage: 'quirky agent send <id> <text> [--wait] [--timeout <ms>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text', 'wait', 'timeout'],
    positionalArgs: ['id', 'text'],
    notes: [
      'Same as `quirky chat send <id> <text>`. --wait blocks until the turn finishes, fails or needs input, then prints the final assistant message; exits 6 if --timeout (default 600000) elapses first.'
    ],
    examples: ['quirky agent send claude_0b1c2d3e_4f5a "summarize the diff" --wait']
  }
]
