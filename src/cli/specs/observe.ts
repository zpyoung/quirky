import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

const SCOPE_FLAGS = ['project', 'agent']
const PROJECT_NOTE =
  '--project takes a project name or ID, or folder:<id> for a folder workspace. --agent defaults to pi-bolt, the one agent that sends events today. Its Activity trace module must be on.'
const HOST_NOTE =
  'Applies to one host: this computer, or a paired server with --environment or --pairing-code. That host must hold the project’s files; a project that is only on an SSH host is not supported.'

export const OBSERVE_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['observe', 'enable'],
    summary: 'Let one agent send redacted trace events for one project',
    usage:
      'quirky observe enable --project <project> [--agent <agent>] [--workspace <id>]... [--branch <name>]... [--hold-out <workspace-id>]... [--export-to <store>]... [--max-days <days>] [--max-mb <megabytes>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      ...SCOPE_FLAGS,
      'workspace',
      'branch',
      'hold-out',
      'export-to',
      'max-days',
      'max-mb'
    ],
    repeatableFlags: ['workspace', 'branch', 'hold-out', 'export-to'],
    notes: [
      PROJECT_NOTE,
      HOST_NOTE,
      'Observe is off until you run this. It keeps event types, counts, times, outcomes and known names. Every other value is replaced by a fingerprint that changes when you stop, erase or change the scope.',
      'Sessions in a --hold-out workspace are never collected, for example the ones an evaluation is scored on.',
      '--export-to trajectdb also copies the events to this host’s TrajectDB. Set it up with `quirky trajectory-store enable` first or later; until it runs, the events wait in the history.',
      'Each run replaces the earlier settings. History is kept for 14 days and up to 32 MB unless you set --max-days (1-90) or --max-mb (1-512).'
    ],
    examples: [
      'quirky observe enable --project my-app',
      'quirky observe enable --project my-app --branch main --max-days 7',
      'quirky observe enable --project my-app --export-to trajectdb'
    ]
  },
  {
    path: ['observe', 'status'],
    summary: 'Show Observe grants, stored and lost events, exports and pending deletions',
    usage: 'quirky observe status [--project <project>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'project'],
    notes: [HOST_NOTE],
    examples: ['quirky observe status']
  },
  {
    path: ['observe', 'history'],
    summary: 'Print the stored events of one project, one JSON event per line',
    usage:
      'quirky observe history --project <project> [--agent <agent>] [--collection <id>] [--run <id>] [--cursor <cursor>] [--limit <count>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...SCOPE_FLAGS, 'collection', 'run', 'cursor', 'limit'],
    notes: [
      PROJECT_NOTE,
      'Shows the newest collection. Name an older one from `quirky observe status` with --collection.'
    ],
    examples: ['quirky observe history --project my-app --limit 50']
  },
  {
    path: ['observe', 'cost'],
    summary:
      'Show what one project’s requests cost, where prompt reuse was lost and what was read twice',
    usage: 'quirky observe cost --project <project> [--agent <agent>] [--collection <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...SCOPE_FLAGS, 'collection'],
    notes: [
      PROJECT_NOTE,
      'Works from the events this host stored, and asks no provider. A charge comes from the provider. An estimate names its price table and version. Tokens without a price and missing counts are listed as such, never as zero.',
      'A change that is listed beside a lost cache read coincided with it. That doesn’t prove the cause.',
      'Shows the newest collection. Name an older one from `quirky observe status` with --collection. --json also has each turn and request.'
    ],
    examples: ['quirky observe cost --project my-app']
  },
  {
    path: ['observe', 'stop'],
    summary: 'Stop collecting for one project and keep its history',
    usage: 'quirky observe stop --project <project> [--agent <agent>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...SCOPE_FLAGS],
    notes: [
      PROJECT_NOTE,
      'Takes effect at once for sessions and exports. Use `quirky observe erase` to delete what was collected.'
    ],
    examples: ['quirky observe stop --project my-app']
  },
  {
    path: ['observe', 'erase'],
    destructive: true,
    summary: 'Delete the history of one project here and in every store that got it',
    usage: 'quirky observe erase --project <project> [--agent <agent>] [--yes] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...SCOPE_FLAGS, 'yes'],
    notes: [
      PROJECT_NOTE,
      'Needs --yes. Collection stays on if it was on; stop it first to end both.',
      'A store that is offline shows as pending and is asked again until it confirms. The chat itself is not changed.',
      'TrajectDB keeps deleted rows in its write log. To remove those bytes, run `quirky trajectory-store disable` and delete its data folder.'
    ],
    examples: ['quirky observe erase --project my-app --yes']
  },
  {
    path: ['observe', 'retention-list'],
    summary: 'List the redacted output handles that pinning or denying can name',
    usage:
      'quirky observe retention-list --project <project> [--agent <agent>] [--collection <id>] [--cursor <cursor>] [--limit <count>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...SCOPE_FLAGS, 'collection', 'cursor', 'limit'],
    notes: [
      PROJECT_NOTE,
      'Handles only: no output text is shown, in either mode. A handle names one output revision in one collection; copy it into observe retention-set, or give the plain name the producer used and the host fingerprints it once. The session handle shown is the addressable chat handle for --session; run handles are not sessions. One bounded page per call, like observe history; pass the printed --cursor to continue.'
    ],
    examples: ['quirky observe retention-list --project my-app']
  },
  {
    path: ['observe', 'retention-inspect'],
    summary: 'Show the recorded pin/deny attestation and its current revision',
    usage:
      'quirky observe retention-inspect --project <project> [--agent <agent>] [--collection <id>] [--session <chat-id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...SCOPE_FLAGS, 'collection', 'session'],
    notes: [
      PROJECT_NOTE,
      'A cleared control still shows its revision as an inactive tombstone, so a stale writer cannot revive it. No row shown means nothing was ever recorded.'
    ],
    examples: ['quirky observe retention-inspect --project my-app']
  },
  {
    path: ['observe', 'retention-set'],
    summary: 'Record which outputs shadow retention advice must pin or must never recommend',
    usage:
      'quirky observe retention-set --project <project> [--agent <agent>] [--collection <id>] [--session <chat-id>] --branch <name-or-handle> [--pin <output>]... [--deny <output>]... --revision <n> [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      ...SCOPE_FLAGS,
      'collection',
      'session',
      'branch',
      'pin',
      'deny',
      'revision'
    ],
    repeatableFlags: ['pin', 'deny'],
    notes: [
      PROJECT_NOTE,
      'Shadow advice only: this never changes what a request sends. The attestation binds only to outputs present at the next compaction on that branch; anything else is refused as stale. --pin and --deny take handles from retention-list or plain producer names. Denied wins when an output is in both.'
    ],
    examples: [
      'quirky observe retention-set --project my-app --branch main --pin fp:0123456789abcdef0123456789abcdef --revision 0'
    ]
  },
  {
    path: ['observe', 'retention-clear'],
    summary: 'Withdraw the recorded pin/deny attestation at its current revision',
    usage:
      'quirky observe retention-clear --project <project> [--agent <agent>] [--collection <id>] [--session <chat-id>] --revision <n> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...SCOPE_FLAGS, 'collection', 'session', 'revision'],
    notes: [
      PROJECT_NOTE,
      'The sets become unknown again, never silently empty, at the next revision. A first recording after a clear uses the tombstone revision from retention-inspect.'
    ],
    examples: ['quirky observe retention-clear --project my-app --revision 2']
  }
]
