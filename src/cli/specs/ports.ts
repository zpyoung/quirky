import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const PORTS_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['ports'],
    summary: 'List the listening ports Quirky detected for a workspace',
    usage: 'quirky ports [--worktree <selector>] [--all] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'all'],
    notes: [
      'Defaults to the Quirky workspace that contains the current directory.',
      'Scans the host the workspace runs on and lists the ports Quirky tied to it, by process working directory (match=cwd) or command line (match=command).',
      '--all lists every listener found on that host, including other workspaces and processes Quirky could not tie to one. A native folder workspace needs --all, because Quirky does not tie ports to folders.',
      'url is the address the dev server printed in an Quirky terminal; it is missing when Quirky did not see one.'
    ],
    examples: [
      'quirky ports',
      'quirky ports --worktree branch:feature/login --json',
      'quirky ports --all',
      "quirky ports --json | jq -r '.result.ports[0].advertisedUrl'"
    ]
  }
]
