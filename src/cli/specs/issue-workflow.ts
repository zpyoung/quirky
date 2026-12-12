import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

// `--group` is a global presence flag; workflow commands take it as a value via `valueFlags`.
const TARGET_FLAGS = ['workspace', 'project', 'group', 'group-selector']
const PROPOSAL_NOTE =
  'An agent is never a reviewer: enabling a workflow, or editing one that is on, saves a proposal (exit 0) that a person accepts in Quirky.'

const ISSUE_WORKFLOW_SPECS: CommandSpec[] = [
  {
    path: ['issue', 'workflow', 'list'],
    summary: 'List the workflows of the project in the order they are tried',
    usage: 'quirky issue workflow list [--archived] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'archived'],
    booleanFlags: ['archived']
  },
  {
    path: ['issue', 'workflow', 'show'],
    summary: 'Show a workflow, or one of its revisions, with its YAML on request',
    usage: 'quirky issue workflow show <workflow> [--rev <n>] [--yaml] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'workflow', 'rev', 'yaml'],
    positionalArgs: ['workflow'],
    booleanFlags: ['yaml']
  },
  {
    path: ['issue', 'workflow', 'create'],
    summary: 'Create a workflow from a YAML file or a starter; it starts off',
    usage:
      'quirky issue workflow create (--file <path|-> | --template <fix-a-bug|route-to-a-workstream|follow-up-after-merge>) [--name <text>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'file', 'template', 'name'],
    examples: ['quirky issue workflow create --template fix-a-bug --name "Hot bugs"'],
    notes: ['Exit code 2 lists each problem as <line>:<column> <message> on stderr.']
  },
  {
    path: ['issue', 'workflow', 'edit'],
    summary: 'Replace the YAML of a workflow, or change its name, cap, approval or claim mode',
    usage:
      'quirky issue workflow edit <workflow> [--file <path|->] [--name <text>] [--max-active <n>] [--approval <ask|auto>] [--also-runs <true|false>] [--if-revision <n>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      ...TARGET_FLAGS,
      'workflow',
      'file',
      'name',
      'max-active',
      'approval',
      'also-runs',
      'if-revision'
    ],
    positionalArgs: ['workflow'],
    notes: [
      PROPOSAL_NOTE,
      '--if-revision is the live revision the edit is based on; exit code 5 means it moved.'
    ]
  },
  {
    path: ['issue', 'workflow', 'enable'],
    summary: 'Ask for a workflow to be turned on',
    usage: 'quirky issue workflow enable <workflow> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'workflow'],
    positionalArgs: ['workflow'],
    notes: [PROPOSAL_NOTE]
  },
  {
    path: ['issue', 'workflow', 'disable'],
    summary: 'Turn a workflow off; runs in flight finish',
    usage: 'quirky issue workflow disable <workflow> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'workflow'],
    positionalArgs: ['workflow']
  },
  {
    path: ['issue', 'workflow', 'archive'],
    summary: 'Archive a workflow; it stops matching and can be restored',
    usage: 'quirky issue workflow archive <workflow> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'workflow'],
    positionalArgs: ['workflow']
  },
  {
    path: ['issue', 'workflow', 'restore'],
    summary: 'Restore an archived workflow to its old place, turned off',
    usage: 'quirky issue workflow restore <workflow> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'workflow'],
    positionalArgs: ['workflow']
  },
  {
    path: ['issue', 'workflow', 'order'],
    summary: 'Put workflows first, in the order given',
    usage: 'quirky issue workflow order <workflow> <workflow>... [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'workflow'],
    positionalArgs: ['workflow'],
    variadicPositional: true,
    repeatableFlags: ['workflow']
  },
  {
    path: ['issue', 'workflow', 'test'],
    summary: 'Show what a workflow would do for one issue, starting nothing',
    usage:
      'quirky issue workflow test <workflow> --issue <id> [--assume <step>=<output>]... [--file <path|->] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'workflow', 'issue', 'assume', 'file'],
    positionalArgs: ['workflow'],
    repeatableFlags: ['assume'],
    notes: ['--file tests an unsaved draft. Steps you do not assume end done, and waits end met.']
  },
  {
    path: ['issue', 'workflow', 'run'],
    summary: 'Start a workflow by hand on named issues, or on every issue that matches now',
    usage: 'quirky issue workflow run <workflow> (--issue <id>... | --matches) [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'workflow', 'issue', 'matches'],
    positionalArgs: ['workflow'],
    repeatableFlags: ['issue'],
    booleanFlags: ['matches'],
    notes: [
      '--issue works for an issue that does not match the trigger. --matches skips issues held on an unmerged branch.',
      'Exit code 5 names each issue that cannot start; the others still start.'
    ]
  },
  {
    path: ['issue', 'workflow', 'runs'],
    summary: 'List workflow runs, newest first',
    usage:
      'quirky issue workflow runs [--state <state,...>] [--workflow <workflow>] [--issue <id>] [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'state', 'workflow', 'issue', 'limit']
  },
  {
    path: ['issue', 'workflow', 'approve'],
    summary: 'Approve the plan a run is waiting on',
    usage: 'quirky issue workflow approve <run-id> [--offer <offer-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'run-id', 'offer'],
    positionalArgs: ['run-id'],
    notes: [
      'Prints the offer it approves. With --offer it approves exactly that offer and exits 5 if the plan changed since you looked.'
    ]
  },
  {
    path: ['issue', 'workflow', 'dismiss'],
    summary: 'Dismiss the plan a run is waiting on, ending the run',
    usage: 'quirky issue workflow dismiss <run-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'run-id'],
    positionalArgs: ['run-id']
  },
  {
    path: ['issue', 'workflow', 'retry'],
    summary: 'Retry a failed run from its failed step, or from a named step',
    usage: 'quirky issue workflow retry <run-id> [--step <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'run-id', 'step'],
    positionalArgs: ['run-id']
  },
  {
    path: ['issue', 'workflow', 'cancel'],
    summary: 'Cancel a run and list the work it leaves running',
    usage: 'quirky issue workflow cancel <run-id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...TARGET_FLAGS, 'run-id'],
    positionalArgs: ['run-id']
  }
]

export const ISSUE_WORKFLOW_COMMAND_SPECS: CommandSpec[] = ISSUE_WORKFLOW_SPECS.map((spec) => ({
  ...spec,
  valueFlags: ['group']
}))
