import { GLOBAL_FLAGS, type CommandSpec } from '../args'

const ID_NOTE =
  'Omit --id when running inside a workstream orchestrator session; the app resolves the workstream from the calling session.'

export const WORKSTREAM_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['workstream', 'show'],
    summary: 'Show a workstream: members, todos, worker usage, and recent activity',
    usage: 'quirky workstream show [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    notes: [ID_NOTE],
    examples: ['quirky workstream show', 'quirky workstream show --id ws_01J000000000000000000000']
  },
  {
    path: ['workstream', 'todo', 'add'],
    summary: 'Add a todo to the workstream',
    usage: 'quirky workstream todo add <text> [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text'],
    positionalArgs: ['text'],
    notes: [ID_NOTE],
    examples: ['quirky workstream todo add "Migrate the settings page"']
  },
  {
    path: ['workstream', 'todo', 'update'],
    summary: 'Change a todo text, state, or owner',
    usage:
      'quirky workstream todo update <todoId> [--text <text>] [--state open|in-progress|done] [--owner <sessionId>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'todo-id', 'text', 'state', 'owner'],
    positionalArgs: ['todo-id'],
    notes: [
      'Only the flags you pass change. Put the todo id before any flag so it is not read as a flag value.',
      ID_NOTE
    ],
    examples: ['quirky workstream todo update todo_1 --state in-progress --owner term_abc']
  },
  {
    path: ['workstream', 'todo', 'done'],
    summary: 'Mark a todo done',
    usage: 'quirky workstream todo done <todoId> [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'todo-id'],
    positionalArgs: ['todo-id'],
    notes: [ID_NOTE],
    examples: ['quirky workstream todo done todo_1']
  },
  {
    path: ['workstream', 'todo', 'reorder'],
    summary: 'Set the todo order',
    usage: 'quirky workstream todo reorder <todoId>... [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'todo-id'],
    positionalArgs: ['todo-id'],
    variadicPositional: true,
    repeatableFlags: ['todo-id'],
    notes: ['List every todo id exactly once, in the new order.', ID_NOTE],
    examples: ['quirky workstream todo reorder todo_2 todo_1 todo_3']
  },
  {
    path: ['workstream', 'log'],
    summary: 'Record a decision in the workstream log',
    usage: 'quirky workstream log <decision> [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text'],
    positionalArgs: ['text'],
    notes: [ID_NOTE],
    examples: ['quirky workstream log "Keeping the legacy endpoint until mobile ships"']
  },
  {
    path: ['workstream', 'escalate'],
    summary: 'Ask the user to decide on behalf of a worker',
    usage:
      'quirky workstream escalate --worker <sessionId> [--request <requestId>] --question <text> --option <id>=<label> [--option <id>=<label>]... [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'worker', 'request', 'question', 'option'],
    repeatableFlags: ['option'],
    notes: [
      'Give at least two options. Prints the escalation id; the user answer is delivered back to the worker.',
      ID_NOTE
    ],
    examples: [
      'quirky workstream escalate --worker term_abc --question "Overwrite the config?" --option yes=Overwrite --option no=Keep'
    ]
  },
  {
    path: ['workstream', 'milestone'],
    summary: 'Record a milestone in the workstream activity feed',
    usage: 'quirky workstream milestone <text> [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text'],
    positionalArgs: ['text'],
    notes: [ID_NOTE],
    examples: ['quirky workstream milestone "Backend half merged"']
  },
  {
    path: ['workstream', 'attach-file'],
    summary: 'Copy a file from a worker workspace into the workstream attachments',
    usage: 'quirky workstream attach-file --worker <sessionId> <path> [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'worker', 'path'],
    positionalArgs: ['path'],
    notes: ['Prints the destination path of the copy.', ID_NOTE],
    examples: ['quirky workstream attach-file --worker term_abc docs/design.md']
  },
  {
    path: ['workstream', 'list'],
    summary: 'List workstreams',
    usage: 'quirky workstream list [--archived] [--query <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'archived', 'query'],
    booleanFlags: ['archived'],
    examples: ['quirky workstream list', 'quirky workstream list --archived --query billing']
  }
]
