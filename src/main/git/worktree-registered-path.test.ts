import { expect, it } from 'vitest'
import { resolveRegisteredWorktreePath } from './worktree-path-comparison'

it.each([
  ['absolute', '/v/my-repo/t/.git\n', '/v/repo/.git/worktrees/t', '/v/My-Repo/t', '/v/my-repo/t'],
  [
    'relative',
    '../../../../my-repo/t/.git\n',
    '/v/repo/.git/worktrees/t',
    '/v/My-Repo/t',
    '/v/my-repo/t'
  ],
  ['stale', '/v/moved/t/.git\n', '/v/repo/.git/worktrees/t', '/v/My-Repo/t', '/v/My-Repo/t'],
  ['empty', '', '/v/repo/.git/worktrees/t', '/v/My-Repo/t', '/v/My-Repo/t']
])(
  'adopts a %s backlink only when it differs from the toplevel by case',
  (_, file, gitDir, topLevel, expected) => {
    expect(resolveRegisteredWorktreePath(file, gitDir, topLevel)).toBe(expected)
  }
)
