import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

const REVIEW_TARGET_FLAGS = [...GLOBAL_FLAGS, 'worktree', 'host']
const REVIEW_TARGET_NOTE =
  'Defaults to the worktree that contains the current directory. A folder workspace, a detached HEAD, or a branch without an open PR/MR answers "no review" with the reason.'

export const REVIEW_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['review', 'show'],
    summary: "Show a worktree's PR or MR, read fresh from GitHub or GitLab",
    usage: 'quirky review show [--worktree <selector>] [--host <host>] [--json]',
    allowedFlags: REVIEW_TARGET_FLAGS,
    notes: [REVIEW_TARGET_NOTE],
    examples: ['quirky review show --json', 'quirky review show --worktree branch:my-fix']
  },
  {
    path: ['review', 'checks'],
    summary: "List a review's checks on its current head and the provider's merge verdict",
    usage: 'quirky review checks [--worktree <selector>] [--host <host>] [--json]',
    allowedFlags: REVIEW_TARGET_FLAGS,
    notes: [REVIEW_TARGET_NOTE]
  },
  {
    path: ['review', 'failures'],
    summary: 'Show the failing CI jobs on the review head with the tail of each log',
    usage:
      'quirky review failures [--worktree <selector>] [--host <host>] [--max-lines <n>] [--json]',
    allowedFlags: [...REVIEW_TARGET_FLAGS, 'max-lines'],
    notes: [
      REVIEW_TARGET_NOTE,
      'At most five jobs; each log tail keeps 200 lines unless --max-lines (up to 400).'
    ]
  },
  {
    path: ['review', 'merge'],
    summary: "Merge a worktree's review once the provider's merge gates pass",
    usage:
      'quirky review merge [--worktree <selector>] [--host <host>] [--method merge|squash|rebase] [--yes] [--json]',
    allowedFlags: [...REVIEW_TARGET_FLAGS, 'method', 'yes'],
    notes: [
      REVIEW_TARGET_NOTE,
      'Without --yes it answers needs_confirmation with a preview and merges nothing.',
      'Enqueues instead when the repository requires a merge queue. The provider re-checks its merge gates at merge time and refuses if any no longer pass.'
    ],
    examples: ['quirky review merge', 'quirky review merge --method squash --yes']
  }
]
