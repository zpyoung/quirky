import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

// `--group` is a global presence flag; issue commands take it as a value via `valueFlags`.
const TARGET_FLAGS = ['workspace', 'project', 'group', 'group-selector']
const ISSUE_FIELD_FLAGS = ['title', 'description', 'kind', 'priority', 'label', 'location']
const DECISION_FIELD_FLAGS = ['title', 'status', 'context', 'decision', 'consequences']

const ISSUE_SPECS: CommandSpec[] = [
  {
    path: ['issue', 'list'],
    summary: 'List issues in the current project',
    usage:
      'quirky issue list [--status <s,...>] [--kind <k,...>] [--priority <p,...>] [--label <l>] [--text <t>] [--workspace <sel>|--project <key>|--group=<sel>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'status', 'kind', 'priority', 'label', 'text'],
    repeatableFlags: ['label'],
    examples: ['quirky issue list --status todo,in_progress --priority urgent,high']
  },
  {
    path: ['issue', 'show'],
    summary: 'Show an issue with its activity',
    usage: 'quirky issue show <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'id'],
    positionalArgs: ['id']
  },
  {
    path: ['issue', 'create'],
    summary: 'File an issue; similar open issues stop an agent from filing a duplicate',
    usage:
      'quirky issue create --kind <bug|task|test_gap|idea> --title <text> [--description <text>] [--priority <p>] [--label <l>] [--location <path[:line]>] [--not-duplicate] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, ...ISSUE_FIELD_FLAGS, 'not-duplicate'],
    repeatableFlags: ['label'],
    booleanFlags: ['not-duplicate'],
    examples: [
      'quirky issue create --kind bug --title "Reattach quarantine armed on 1 of 4 swap paths" --location src/main/pty.ts:210'
    ],
    notes: [
      'Exit code 5 means similar issues exist and nothing was filed. Comment on one, or re-run with --not-duplicate.'
    ]
  },
  {
    path: ['issue', 'update'],
    summary: 'Edit an issue, change its status, or cancel it with a reason',
    usage:
      'quirky issue update <id> [--title <text>] [--description <text>] [--kind <k>] [--priority <p>] [--label <l>] [--location <path[:line]>] [--status <s>] [--cancel-reason <r>] [--if-revision <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      ...TARGET_FLAGS,
      'id',
      ...ISSUE_FIELD_FLAGS,
      'status',
      'cancel-reason',
      'if-revision'
    ],
    positionalArgs: ['id'],
    repeatableFlags: ['label']
  },
  {
    path: ['issue', 'comment'],
    summary: 'Add a comment to an issue',
    usage: 'quirky issue comment <id> --body <text> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'id', 'body'],
    positionalArgs: ['id']
  },
  {
    path: ['issue', 'relate'],
    summary: 'Mark an issue as a duplicate of, related to, or blocking another',
    usage:
      'quirky issue relate <id> (--duplicate-of <id> | --related <id> | --blocks <id>) [--remove] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      ...TARGET_FLAGS,
      'id',
      'duplicate-of',
      'related',
      'blocks',
      'remove'
    ],
    positionalArgs: ['id'],
    booleanFlags: ['remove']
  },
  {
    path: ['issue', 'next'],
    summary: 'Show the top ready issue, or claim it with --claim',
    usage: 'quirky issue next [--claim] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'claim'],
    booleanFlags: ['claim'],
    notes: ['Prints "No ready issue" and exits 0 when nothing is ready.']
  },
  {
    path: ['issue', 'triage'],
    summary: 'List issues waiting for triage and what agents changed since you last looked',
    usage: 'quirky issue triage [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS]
  },
  {
    path: ['issue', 'decision', 'list'],
    summary: 'List decisions in the current project',
    usage: 'quirky issue decision list [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS]
  },
  {
    path: ['issue', 'decision', 'show'],
    summary: 'Show a decision with its history',
    usage: 'quirky issue decision show <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'id'],
    positionalArgs: ['id']
  },
  {
    path: ['issue', 'decision', 'create'],
    summary: 'Record a decision',
    usage:
      'quirky issue decision create --title <text> [--context <text>] [--decision <text>] [--consequences <text>] [--status <proposed|accepted|rejected|superseded>] [--superseded-by <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, ...DECISION_FIELD_FLAGS, 'superseded-by']
  },
  {
    path: ['issue', 'decision', 'update'],
    summary: 'Edit a decision or change its status',
    usage:
      'quirky issue decision update <id> [--title <text>] [--status <s>] [--context <text>] [--decision <text>] [--consequences <text>] [--superseded-by <id>] [--if-revision <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      ...TARGET_FLAGS,
      'id',
      ...DECISION_FIELD_FLAGS,
      'superseded-by',
      'if-revision'
    ],
    positionalArgs: ['id']
  }
]

export const ISSUE_COMMAND_SPECS: CommandSpec[] = ISSUE_SPECS.map((spec) => ({
  ...spec,
  valueFlags: ['group']
}))
