import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

const SESSION_NOTE =
  'Runs only inside a Quirky chat: the chat is the one named by QUIRKY_AGENT_SESSION_ID, and files must live in its scratch folder, QUIRKY_CHAT_SCRATCH_DIR.'
const FILE_NOTE =
  '--file is a path inside QUIRKY_CHAT_SCRATCH_DIR; a path outside it is refused before anything is sent.'

export const BRAINSTORM_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['brainstorm', 'step'],
    summary: 'Post the next brainstorm step to the owner, then end your turn',
    usage: 'quirky brainstorm step --file <path> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'file'],
    notes: [
      SESSION_NOTE,
      FILE_NOTE,
      'The step is checked locally first. A refused step prints {"error", "field"} and exits non-zero, and nothing is sent.',
      'Prints {"stepId"}. Only one step can be open at a time, except an edit-card.'
    ],
    examples: ['quirky brainstorm step --file "$QUIRKY_CHAT_SCRATCH_DIR/step.json"']
  },
  {
    path: ['brainstorm', 'status'],
    summary: 'Set or clear the live status line the owner sees while you work',
    usage:
      'quirky brainstorm status [--text <line>] [--stage <stage>] [--progress <n/m>] [--interruptible] [--clear] [--research ran|skipped] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'text',
      'stage',
      'progress',
      'interruptible',
      'clear',
      'research'
    ],
    booleanFlags: ['interruptible', 'clear'],
    notes: [
      SESSION_NOTE,
      '--stage is one of context, gray-areas, questions, approaches, ux-review, design, spec, hand-off.',
      '--interruptible offers the owner Continue without the rest; use it only while research runs.',
      '--research records whether the research swarms ran or were skipped.'
    ],
    examples: [
      'quirky brainstorm status --text "Reading the export code" --stage context',
      'quirky brainstorm status --text "Checking 3 approaches" --stage approaches --progress 2/3 --interruptible',
      'quirky brainstorm status --research skipped',
      'quirky brainstorm status --clear'
    ]
  },
  {
    path: ['brainstorm', 'decide'],
    summary: "Replace the decisions list in the owner's side panel",
    usage: 'quirky brainstorm decide --file <path> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'file'],
    notes: [
      SESSION_NOTE,
      FILE_NOTE,
      'The file is a JSON array holding the full list; each entry is {id, stage, area, label, value, status, note?} with status confirmed, assumed or open.',
      'Prints {"count"}.'
    ],
    examples: ['quirky brainstorm decide --file "$QUIRKY_CHAT_SCRATCH_DIR/decisions.json"']
  },
  {
    path: ['brainstorm', 'reply'],
    summary: "Answer the owner's comment in its thread",
    usage:
      'quirky brainstorm reply --thread <id> --text <text> [--resolve addressed|not-addressed] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'thread', 'text', 'resolve'],
    notes: [
      SESSION_NOTE,
      'The thread id comes from the comment event. --resolve closes the thread; leave it off to keep the thread open.'
    ],
    examples: [
      'quirky brainstorm reply --thread <id> --text "Moved to the header on mobile." --resolve addressed'
    ]
  },
  {
    path: ['brainstorm', 'mock'],
    summary: 'Register a version of the clickable mock for the UX review',
    usage:
      'quirky brainstorm mock --file <path> --version <n> --screens <path> [--changed <path>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'file', 'version', 'screens', 'changed'],
    notes: [
      SESSION_NOTE,
      '--file is the mock HTML, --screens the screen inventory JSON and --changed the {"changed": [pin keys]} JSON; all three must be inside QUIRKY_CHAT_SCRATCH_DIR.',
      'Versions count up from 1; registering the latest version again replaces it. Prints {"version"}.'
    ],
    examples: [
      'quirky brainstorm mock --file "$QUIRKY_CHAT_SCRATCH_DIR/mock-v1.html" --version 1 --screens "$QUIRKY_CHAT_SCRATCH_DIR/screens.json"',
      'quirky brainstorm mock --file "$QUIRKY_CHAT_SCRATCH_DIR/mock-v2.html" --version 2 --screens "$QUIRKY_CHAT_SCRATCH_DIR/screens.json" --changed "$QUIRKY_CHAT_SCRATCH_DIR/changed-v2.json"'
    ]
  },
  {
    path: ['brainstorm', 'spec'],
    summary: 'Store the written spec in the brainstorm session folder',
    usage: 'quirky brainstorm spec --file <path> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'file'],
    notes: [
      SESSION_NOTE,
      FILE_NOTE,
      'The file is the spec as markdown. Quirky keeps it in the session folder and does not commit it. Prints {"path"}.'
    ],
    examples: ['quirky brainstorm spec --file "$QUIRKY_CHAT_SCRATCH_DIR/logic.md"']
  }
]
