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
      'quirky workstream escalate --worker <sessionId> [--request <requestId>] --question <text> --option <id>=<label> [--option <id>=<label>]... [--floor scope-change|irreversible] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'worker', 'request', 'question', 'option', 'floor'],
    repeatableFlags: ['option'],
    notes: [
      'Give at least two options. Prints the escalation id; the user answer is delivered back to the worker.',
      'Pass --floor when the answer changes scope or acceptance criteria (scope-change), or the worker says the action is irreversible (irreversible); the user then always decides.',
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
    path: ['workstream', 'decision', 'request'],
    summary: 'Ask for a decision you cannot settle yourself',
    usage:
      'quirky workstream decision request --question <text> [--option <id>=<label>]... [--todo <id>]... [--worker <sessionId>]... [--floor scope-change|irreversible] [--request <requestId>] [--id <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'question',
      'option',
      'todo',
      'worker',
      'floor',
      'request'
    ],
    repeatableFlags: ['option', 'todo', 'worker'],
    notes: [
      'Returns at once with the decision id; the answer arrives as a signal. Give no --option for a free-text answer.',
      'Pass --floor scope-change for changes to scope or acceptance criteria, and --floor irreversible when the action cannot be undone: the user then always decides.',
      ID_NOTE
    ],
    examples: [
      'quirky workstream decision request --question "Use the v2 API?" --option yes=Use --option no=Keep'
    ]
  },
  {
    path: ['workstream', 'decision', 'settle'],
    summary: 'Settle a decision by citing an earlier answer or a standing rule',
    usage:
      'quirky workstream decision settle <decisionId> (--option <id> | --text <text>) --precedent <decisionId|ruleId> [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'decision-id', 'option', 'text', 'precedent'],
    positionalArgs: ['decision-id'],
    notes: [
      'Only the liaison settles, and only with a precedent: a decision you answered earlier or a standing rule. Pass anything else.',
      ID_NOTE
    ],
    examples: ['quirky workstream decision settle dec_1 --option yes --precedent dec_0']
  },
  {
    path: ['workstream', 'decision', 'pass'],
    summary: 'Pass a decision to the user, optionally rewording it',
    usage:
      'quirky workstream decision pass <decisionId> [--question <text>] [--option <id>=<label>]... [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'decision-id', 'question', 'option'],
    positionalArgs: ['decision-id'],
    repeatableFlags: ['option'],
    notes: ['Only the liaison passes. Omit --question and --option to show the original.', ID_NOTE],
    examples: ['quirky workstream decision pass dec_1 --question "Ship the v2 API this week?"']
  },
  {
    path: ['workstream', 'decision', 'list'],
    summary: 'List the decisions and standing rules of the workstream',
    usage:
      'quirky workstream decision list [--state awaiting-liaison|waiting-on-you|settled] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'state'],
    notes: [ID_NOTE],
    examples: ['quirky workstream decision list --state awaiting-liaison']
  },
  {
    path: ['workstream', 'report'],
    summary: 'Report progress to the liaison',
    usage: 'quirky workstream report <text> [--milestone] [--todo <id>]... [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text', 'milestone', 'todo'],
    positionalArgs: ['text'],
    booleanFlags: ['milestone'],
    repeatableFlags: ['todo'],
    notes: ['--milestone also notifies the user.', ID_NOTE],
    examples: ['quirky workstream report "API half merged" --milestone --todo todo_1']
  },
  {
    path: ['workstream', 'directive'],
    summary: 'Give the orchestrator an instruction',
    usage: 'quirky workstream directive <text> [--todo <id>]... [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text', 'todo'],
    positionalArgs: ['text'],
    repeatableFlags: ['todo'],
    notes: ['Only the liaison gives directives.', ID_NOTE],
    examples: ['quirky workstream directive "Hold the release until the migration lands"']
  },
  {
    path: ['workstream', 'summary', 'set'],
    summary: 'Rewrite the workstream summary shown at the top of the dashboard',
    usage:
      'quirky workstream summary set --stand <text> --next <text> [--risks <text>] --reason report|milestone|asked [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stand', 'next', 'risks', 'reason'],
    notes: [
      'Only the liaison writes the summary, and each call replaces all three parts. Omit --risks when there are none.',
      'Each part is at most 600 characters. Leave decisions out; they go through `decision pass`.',
      'A rewrite identical to the current version is not stored.',
      ID_NOTE
    ],
    examples: [
      'quirky workstream summary set --stand "API merged (PR #801)" --next "Open the UI PR once decision 5 is answered" --reason report'
    ]
  },
  {
    path: ['workstream', 'rule', 'add'],
    summary: 'Add a standing rule the liaison settles by',
    usage: 'quirky workstream rule add <text> [--from <decisionId>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text', 'from'],
    positionalArgs: ['text'],
    notes: [ID_NOTE],
    examples: ['quirky workstream rule add "Prefer the existing endpoint over a new one"']
  },
  {
    path: ['workstream', 'rule', 'rm'],
    summary: 'Remove a standing rule',
    usage: 'quirky workstream rule rm <ruleId> [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'rule-id'],
    positionalArgs: ['rule-id'],
    notes: ['The rule stays readable in the history; it stops applying.', ID_NOTE],
    examples: ['quirky workstream rule rm rule_1']
  },
  {
    path: ['workstream', 'list'],
    summary: 'List workstreams',
    usage: 'quirky workstream list [--archived] [--query <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'archived', 'query'],
    booleanFlags: ['archived'],
    examples: ['quirky workstream list', 'quirky workstream list --archived --query billing']
  },
  {
    path: ['workstream', 'stage', 'show'],
    summary: 'Show the current or named pipeline stage',
    usage: 'quirky workstream stage show [<stageId>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage'],
    positionalArgs: ['stage'],
    notes: [ID_NOTE],
    examples: ['quirky workstream stage show', 'quirky workstream stage show review']
  },
  {
    path: ['workstream', 'stage', 'launch'],
    summary: 'Launch a stage session for a role and optional workspace member',
    usage:
      'quirky workstream stage launch --role work|check|fix [--stage <stageId>] [--member <workspaceKey>] [--host <hostId>] [--relaunch] --brief <text> [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'role', 'stage', 'member', 'host', 'relaunch', 'brief'],
    booleanFlags: ['relaunch'],
    notes: [ID_NOTE],
    examples: [
      'quirky workstream stage launch --role check --member worktree:wt-api --brief "Review API changes"'
    ]
  },
  {
    path: ['workstream', 'stage', 'advance'],
    summary: 'Evaluate the current stage gate and advance when passed',
    usage: 'quirky workstream stage advance [<stageId>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage'],
    positionalArgs: ['stage'],
    notes: [ID_NOTE],
    examples: ['quirky workstream stage advance']
  },
  {
    path: ['workstream', 'stage', 'skip'],
    summary: 'Request to skip a pipeline stage',
    usage: 'quirky workstream stage skip --reason <text> [<stageId>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'reason'],
    positionalArgs: ['stage'],
    notes: [ID_NOTE],
    examples: ['quirky workstream stage skip --reason "No UI changes"']
  },
  {
    path: ['workstream', 'stage', 'verdict'],
    summary: 'Record a reviewer check verdict for the current stage',
    usage:
      'quirky workstream stage verdict --pass|--fail --summary <text> [--finding-key <k>]... [--relayed-from <sessionId>] [<stageId>] [--id <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'stage',
      'pass',
      'fail',
      'summary',
      'finding-key',
      'relayed-from'
    ],
    booleanFlags: ['pass', 'fail'],
    repeatableFlags: ['finding-key'],
    positionalArgs: ['stage'],
    notes: [ID_NOTE],
    examples: ['quirky workstream stage verdict --pass --summary "All checks look clean"']
  },
  {
    path: ['workstream', 'stage', 'handoff'],
    summary: 'Record a stage handoff note, outputs, or declared reproduction test',
    usage:
      'quirky workstream stage handoff --note <text> [--output <key>=<path>]... [--test-command <cmd>] [--test-file <path>] [<stageId>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'note', 'output', 'test-command', 'test-file'],
    repeatableFlags: ['output'],
    positionalArgs: ['stage'],
    notes: [ID_NOTE],
    examples: [
      'quirky workstream stage handoff --note "Repro fails at base" --test-command "vitest run" --test-file tests/repro.test.ts'
    ]
  },
  {
    path: ['workstream', 'stage', 'tasks', 'submit'],
    summary: 'Submit the task graph for a task-graph stage',
    usage: 'quirky workstream stage tasks submit --file <path> [--stage <id>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'file'],
    notes: [
      '--file holds JSON: an array of tasks, or an object with a tasks array. Each task has id, title, contract, acceptance, scopeFiles, memberKey, dependsOn and orderAfter.',
      ID_NOTE
    ],
    examples: ['quirky workstream stage tasks submit --file tasks.json']
  },
  {
    path: ['workstream', 'stage', 'tasks', 'amend'],
    summary: 'Add, revise or reclassify tasks in the submitted task graph',
    usage: 'quirky workstream stage tasks amend --file <path> [--stage <id>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'file'],
    notes: ['--file holds a JSON object with any of add, revise and reclassify.', ID_NOTE],
    examples: ['quirky workstream stage tasks amend --file amend.json']
  },
  {
    path: ['workstream', 'stage', 'task'],
    summary: 'Widen, redispatch, drop, stop or complete one task of a task-graph stage',
    usage:
      'quirky workstream stage task <widen|redispatch|drop|stop|complete> --task <id> --reason <text> [--add-scope <path>]... [--contract-file <path>] [--head <sha>] [--stage <id>] [--id <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'id',
      'stage',
      'action',
      'task',
      'reason',
      'add-scope',
      'contract-file',
      'head'
    ],
    positionalArgs: ['action'],
    repeatableFlags: ['add-scope'],
    notes: [
      'Put the action before any flag so it is not read as a flag value.',
      '--add-scope names files to add to the task scope (widen); --contract-file replaces the task contract (redispatch); --head is the commit to accept (complete).',
      ID_NOTE
    ],
    examples: [
      'quirky workstream stage task widen --task T3 --add-scope src/api/billing.ts --reason "Shared type lives here"'
    ]
  },
  {
    path: ['workstream', 'stage', 'rework'],
    summary: 'Ask for a task to be reworked after a checkpoint review',
    usage:
      'quirky workstream stage rework --checkpoint <id> --task <id> --reason <text> [--stage <id>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'checkpoint', 'task', 'reason'],
    notes: [ID_NOTE],
    examples: [
      'quirky workstream stage rework --checkpoint cp1 --task T4 --reason "Builds on the superseded T2"'
    ]
  },
  {
    path: ['workstream', 'stage', 'lens-report'],
    summary: 'Report the findings of the lens this session reviewed',
    usage: 'quirky workstream stage lens-report --file <path> [--stage <id>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'file'],
    notes: ['--file holds the lens report as a JSON object. Only a lens session reports.', ID_NOTE],
    examples: ['quirky workstream stage lens-report --file report.json']
  },
  {
    path: ['workstream', 'stage', 'lens-relaunch'],
    summary: 'Relaunch a lens that crashed, timed out or could not review',
    usage: 'quirky workstream stage lens-relaunch --lens <id> [--stage <id>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'lens'],
    notes: [ID_NOTE],
    examples: ['quirky workstream stage lens-relaunch --lens security-failure-modes']
  },
  {
    path: ['workstream', 'stage', 'rulings'],
    summary: 'Rule on every finding of the current review round',
    usage: 'quirky workstream stage rulings --file <path> [--stage <id>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'file'],
    notes: [
      '--file holds JSON: an array of rulings, or an object with a rulings array. Rule on every finding.',
      ID_NOTE
    ],
    examples: ['quirky workstream stage rulings --file rulings.json']
  },
  {
    path: ['workstream', 'stage', 'fix-packets'],
    summary: 'Submit fix packets for the accepted findings',
    usage: 'quirky workstream stage fix-packets --file <path> [--stage <id>] [--id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'stage', 'file'],
    notes: [
      '--file holds JSON: an array of packets, or an object with a packets array. Each packet has id, findingIds, scopeFiles, acceptance, brief and memberKey.',
      ID_NOTE
    ],
    examples: ['quirky workstream stage fix-packets --file packets.json']
  }
]
