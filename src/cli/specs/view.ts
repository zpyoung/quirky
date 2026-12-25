import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'
import {
  DEFINITION_EXAMPLE_NAME,
  VIEW_PRODUCER_EXAMPLES
} from '../../shared/view-spec/view-producer-examples'

const SESSION_NOTE =
  'Runs only inside a Quirky chat: the chat is the one named by QUIRKY_AGENT_SESSION_ID.'
const SPEC_NOTE =
  'The spec is checked locally before anything is sent. A refused spec prints its errors and exits non-zero.'
const REVISION_FLAGS = ['id', 'expected-version', 'operation-id']
const RETRY_NOTE =
  'With --json the result carries operationId. If a command ends without an answer, its error carries the same id: run the identical command again with --operation-id <id>, and a change that was already made is reported, not made twice.'
const VERSION_NOTE =
  '--expected-version is the version you read. It is required for a view that asks for a decision; if the view has moved on, nothing changes and the stale-version error names the current version. Read the view again with quirky view get before you retry.'
const DECISION_NOTE =
  'Add "interaction": {"version": 1, "mode": "action"|"form", "text": "<the decision in plain text>"} beside title and root to ask for one decision. A host that cannot show it opens a read-only summary and sets readOnlySummary. When the result has nextSteps, also ask in your message.'
const GUIDE_NOTE =
  'quirky view guide prints the spec format, every component and complete examples to start from.'
const ANSWER_NOTE =
  'An answer arrives as an ordinary user message; no command waits for it, and it approves no tool, command or permission.'

export const VIEW_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['view', 'guide'],
    summary: 'Print how to show a view in a chat, or one complete example spec',
    usage: 'quirky view guide [--example <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'example'],
    notes: [
      'Read-only. The guide covers what the connected host supports.',
      `--example prints one spec, ready for quirky view open, and needs no host. Examples: ${Object.keys(VIEW_PRODUCER_EXAMPLES).join(', ')}.`,
      `--example ${DEFINITION_EXAMPLE_NAME} prints a view for a project to keep. A plugin's agent tool takes it, not quirky view open.`,
      'quirky view list and quirky view show are about saved workspace views, not views in a chat.'
    ],
    examples: [
      'quirky view guide',
      'quirky view guide --example comparison > view.json',
      'quirky view guide --example form > view.json'
    ]
  },
  {
    path: ['view', 'open'],
    summary: 'Show a visual (page, diagram or view spec) in this chat',
    usage:
      'quirky view open (--spec <@file|json> | --html <file> | --mermaid <file>) [--title <text>] [--placement inline|pane] [--operation-id <id>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'spec',
      'html',
      'mermaid',
      'title',
      'placement',
      'operation-id'
    ],
    notes: [
      SESSION_NOTE,
      GUIDE_NOTE,
      SPEC_NOTE,
      '--html wraps a file as an html node and --mermaid wraps a file as a diagram node; the title defaults to the file name.',
      DECISION_NOTE,
      ANSWER_NOTE,
      RETRY_NOTE
    ],
    examples: [
      'quirky view open --spec @view.json',
      'quirky view open --html report.html --title "Report" --placement pane',
      'quirky view open --mermaid flow.mmd'
    ]
  },
  {
    path: ['view', 'update'],
    summary: 'Replace a view with a new spec as its next version',
    usage:
      'quirky view update --id <viewId> (--spec <@file|json> | --html <file> | --mermaid <file>) [--title <text>] [--expected-version <n>] [--operation-id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...REVISION_FLAGS, 'spec', 'html', 'mermaid', 'title'],
    notes: [
      SESSION_NOTE,
      SPEC_NOTE,
      'A closed or answered view cannot be updated, and a view opened without an interaction never starts asking for one. Open a new view for a new decision.',
      VERSION_NOTE,
      RETRY_NOTE
    ],
    examples: [
      'quirky view update --id <viewId> --spec @view.json',
      'quirky view update --id <viewId> --spec @view.json --expected-version 1 --json'
    ]
  },
  {
    path: ['view', 'patch'],
    summary: 'Change part of a view with add, replace and remove operations',
    usage:
      'quirky view patch --id <viewId> --patch <@file|json> [--expected-version <n>] [--operation-id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...REVISION_FLAGS, 'patch'],
    notes: [
      SESSION_NOTE,
      'The patch is {"ops":[{"op":"add|replace|remove","path":"/root/children/0/props/text","value":...}]}, applied all or nothing, and the result must be a valid spec.',
      VERSION_NOTE,
      RETRY_NOTE
    ],
    examples: [
      'quirky view patch --id <viewId> --patch @patch.json',
      `quirky view patch --id <viewId> --patch '{"ops":[{"op":"replace","path":"/title","value":"Done"}]}'`
    ]
  },
  {
    path: ['view', 'get'],
    summary:
      "Print a view's current spec, version, and whether it is closed, open for an answer or answered",
    usage: 'quirky view get --id <viewId> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    notes: [SESSION_NOTE],
    examples: ['quirky view get --id <viewId> --json']
  },
  {
    path: ['view', 'close'],
    summary: 'Close a view; closing a closed view succeeds',
    usage:
      'quirky view close --id <viewId> [--expected-version <n>] [--operation-id <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, ...REVISION_FLAGS],
    notes: [SESSION_NOTE, VERSION_NOTE, RETRY_NOTE],
    examples: [
      'quirky view close --id <viewId>',
      'quirky view close --id <viewId> --expected-version 2'
    ]
  }
]
