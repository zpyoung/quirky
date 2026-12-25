import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const SAVED_VIEW_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['view', 'list'],
    summary: 'List the workspace views saved on a host',
    usage: 'quirky view list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Includes the built-in All (id all) and Needs you (id needs-you) views, then the saved views in tab order.',
      "Each host answers with its own saved views; pass --environment to read a paired server's.",
      'Read-only: listing or showing a view never changes the view open in any window.'
    ],
    examples: ['quirky view list --json', 'quirky view list --environment build-box --json']
  },
  {
    path: ['view', 'show'],
    summary: "Show a saved workspace view's filters, grouping and sort",
    usage: 'quirky view show <id|name> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'view', 'id'],
    positionalArgs: ['view'],
    notes: [
      'A name matches case-insensitively. When several views share it, pass an id from view list.',
      'Unsaved filter changes in an open window are not part of a view.',
      '--id <viewId> prints a chat view instead, the same as view get.'
    ],
    examples: ['quirky view show needs-you --json', 'quirky view show "In review" --json']
  }
]
