import { GLOBAL_FLAGS, type CommandSpec } from '../args'

const WORKTREE_NOTE =
  '--worktree takes a worktree path or id and defaults to the current directory worktree.'

const WAIT_EXIT_NOTE =
  'Exit codes: 0 when the run finished, 1 when it was stopped or its worktree was removed, 3 when it needs a decision.'

export const PIPELINE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['pipeline', 'run'],
    summary: 'Run a pipeline once on a worktree',
    usage:
      'quirky pipeline run --pipeline <id> --goal <text> [--worktree <path|id>] [--issue <ref>] [--start-stage <id>] [--orchestrator <agent>] [--wait] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'pipeline',
      'goal',
      'worktree',
      'issue',
      'start-stage',
      'orchestrator',
      'wait'
    ],
    booleanFlags: ['wait'],
    notes: [
      WORKTREE_NOTE,
      'Returns at once with the run id and the opened stage unless --wait is passed.',
      '--issue takes an issue URL, owner/repo#number, or a Quirky issue key such as QRK-12. A goal or an issue is required.',
      WAIT_EXIT_NOTE,
      'A refused start exits 2 and prints the reason.'
    ],
    examples: [
      'quirky pipeline run --worktree . --pipeline feature --goal "Add CSV export to reports" --json'
    ]
  },
  {
    path: ['pipeline', 'stop'],
    summary: 'Stop an active pipeline run',
    usage: 'quirky pipeline stop <run-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run-id'],
    positionalArgs: ['run-id'],
    examples: ['quirky pipeline stop ws_01J000000000000000000000']
  },
  {
    path: ['pipeline', 'runs'],
    summary: 'List pipeline runs for a worktree',
    usage: 'quirky pipeline runs [--worktree <path|id>] [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'all'],
    booleanFlags: ['all'],
    notes: [WORKTREE_NOTE, 'Pass --all to list runs on every worktree.'],
    examples: ['quirky pipeline runs --worktree .', 'quirky pipeline runs --all --json']
  },
  {
    path: ['pipeline', 'wait'],
    summary: 'Wait for a pipeline run to finish, stop, or need a decision',
    usage: 'quirky pipeline wait <run-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'run-id'],
    positionalArgs: ['run-id'],
    notes: [WAIT_EXIT_NOTE],
    examples: ['quirky pipeline wait ws_01J000000000000000000000']
  }
]
