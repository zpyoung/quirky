import { GLOBAL_FLAGS, type CommandSpec } from '../args'

export const AGENT_SEND_WAIT_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'send'],
    summary: 'Send a message to a chat or terminal agent by Quirky session ID',
    usage: 'quirky agent send <id> <text> [--now] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text', 'now', 'retry-request'],
    booleanFlags: ['now'],
    positionalArgs: ['id', 'text'],
    notes: [
      'Use a Quirky session ID from `quirky chat list` or `quirky terminal list`, bare or prefixed with quirky_session_id:. For a paired host, pass --environment <host>.',
      'A busy chat queues the message; --now steers its running turn instead. Terminal prompts use the terminal agent’s normal input and do not accept --now.',
      'Accepted means the chat or terminal took the input, not that the agent answered. Wait with `quirky agent wait <request-id>`.',
      'If the reply is lost, repeat the exact send with --retry-request <request-id> as the same caller on the same host. This recovers the original request without starting a fresh send.'
    ],
    examples: [
      'quirky agent send quirky_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 "Run the tests again" --json'
    ]
  },
  {
    path: ['agent', 'wait'],
    summary: 'Wait for the turn that took an agent send message',
    usage: 'quirky agent wait <request-id> [--timeout <seconds>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'request-id', 'timeout'],
    positionalArgs: ['request-id'],
    notes: [
      'Use the request ID from agent send, with the same caller and --environment. The timeout defaults to 60 seconds and can be at most 600.',
      'Done reports the chat turn outcome or observed terminal idle after a correlated turn start. Terminal idle does not prove the agent answered successfully.',
      'Exit codes: 0 for done, 2 for timed_out, 1 for refused, fenced or unproven.'
    ],
    examples: ['quirky agent wait 0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e --timeout 300 --json']
  }
]
