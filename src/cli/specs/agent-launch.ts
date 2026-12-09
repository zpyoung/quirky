import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const AGENT_LAUNCH_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'launch'],
    summary: 'Start an agent in an existing workspace, as a chat or a terminal',
    usage:
      'quirky agent launch --agent <id|chat> [--engine <agent>] [--worktree <selector>] [--prompt <text>] [--model <id>] [--effort <level>] [--surface chat|terminal] [--focus] [--retry-launch <operationId>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'agent',
      'worktree',
      'prompt',
      'model',
      'effort',
      'engine',
      'surface',
      'focus',
      'retry-launch'
    ],
    notes: [
      'Starts the agent in a terminal. `--agent chat` starts a chat instead, on the agent from --engine or, without it, the agent New chats start on in settings. The result says which ran (`outcome.kind`) and why (`receipt.detail`).',
      '--engine <agent> names the agent that runs the chat and is valid only with --agent chat. `--agent <agent> --surface chat` starts the same chat. --surface terminal always runs the agent CLI and cannot combine with --agent chat. A chat that Quirky cannot open there is refused with the reason, and no terminal starts in its place. If chat becomes unavailable after creating a workspace, Quirky keeps the workspace, setup and default tabs and reports the refusal.',
      '--worktree defaults to the native folder workspace or worktree containing the current directory. For a new checkout with its agent, use `quirky worktree create --agent`.',
      '--model takes a provider model id and --effort a reasoning effort for that model; --effort requires --model. They apply to either surface.',
      'The tab opens without switching focus; pass --focus to switch to it.',
      'If the launch reply is lost, re-issue the same command from the same directory on the same host with --retry-launch <operationId> from the error. Never retry as a fresh launch; older hosts require inspecting the workspace first.'
    ],
    examples: [
      'quirky agent launch --agent codex --json',
      'quirky agent launch --agent chat --engine claude --prompt "Review the plan" --json',
      'quirky agent launch --agent codex --model gpt-6-astra --effort high --prompt "Write the design doc" --json',
      'quirky agent launch --agent claude --worktree path:/projects/myapp --focus'
    ]
  },
  {
    path: ['agent', 'installed'],
    summary: 'List the agent CLIs installed on this host, with the IDs --agent takes',
    usage: 'quirky agent installed [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree'],
    notes: [
      "Lists the agents Quirky detects on the host that can start: ones turned off in Settings are left out, and ones set up there with a custom command are included. Each `id` is what `quirky agent launch --agent` takes; `default` marks the user's default agent.",
      '--worktree checks where that workspace runs agents, such as its SSH host.'
    ],
    examples: ['quirky agent installed --json', 'quirky agent installed --worktree active']
  },
  {
    path: ['agent', 'models'],
    summary: 'List the provider model IDs an agent can use at launch',
    usage: 'quirky agent models --agent <id> [--worktree <selector>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'agent', 'worktree'],
    notes: [
      'Use a listed model ID with --model in `quirky agent launch`. Find agent IDs with `quirky agent installed`.',
      'On the first query, Quirky waits for the provider to list models. JSON includes result.models[].id, the catalog origin and its timestamp.'
    ],
    examples: [
      'quirky agent models --agent claude --json',
      'quirky agent models --agent codex --worktree current'
    ]
  }
]
