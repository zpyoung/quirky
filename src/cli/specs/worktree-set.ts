import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const WORKTREE_SET_COMMAND_SPEC: CommandSpec = {
  path: ['worktree', 'set'],
  summary: 'Update Quirky metadata for a worktree',
  usage:
    'quirky worktree set --worktree <selector> [--display-name <name>] [--issue <number|null>] [--pr <number|null>] [--linear-issue <identifier-or-url|null>] [--gitlab-issue <number-or-url|null>] [--gitlab-mr <number-or-url|null>] [--comment <text>] [--workspace-status <id>] [--unread|--read] [--archive|--unarchive] [--tag <name>]... [--untag <name>]... [--parent-worktree <selector>|--no-parent] [--json]',
  allowedFlags: [
    ...GLOBAL_FLAGS,
    'worktree',
    'display-name',
    'issue',
    'pr',
    'linear-issue',
    'gitlab-issue',
    'gitlab-mr',
    'comment',
    'workspace-status',
    'unread',
    'read',
    'archive',
    'unarchive',
    'tag',
    'untag',
    'parent-worktree',
    'no-parent'
  ],
  repeatableFlags: ['tag', 'untag'],
  booleanFlags: ['no-parent'],
  notes: [
    'Workspace status ids match the board columns (defaults: todo, in-progress, in-review, completed); custom statuses use their configured id.',
    'Pass --comment "" (or --comment=) to clear the comment.',
    'Tags are created on first use. Tag names match case-insensitively; manage colors with quirky tag.',
    '--archive hides the workspace on every client and puts it to sleep; --unarchive shows it again.',
    'Pass --display-name "" (or --display-name=) to return a worktree\'s name to automatic, following its branch.',
    'Pass --linear-issue null to clear the Linear issue link.',
    'Pass --pr null, --gitlab-issue null, or --gitlab-mr null to clear only the matching link.',
    'Each link flag updates its own field and leaves unrelated links unchanged. GitLab URLs must match the stored source project or remote; they cannot select a foreign project.'
  ],
  examples: [
    'quirky worktree set --worktree active --linear-issue STA-335 --json',
    'quirky worktree set --worktree active --linear-issue null --json',
    'quirky worktree set --worktree active --comment "" --json',
    'quirky worktree set --worktree active --workspace-status in-review --unread --json',
    'quirky worktree set --worktree active --tag urgent --untag later --json',
    'quirky worktree set --worktree active --archive --json'
  ]
}
