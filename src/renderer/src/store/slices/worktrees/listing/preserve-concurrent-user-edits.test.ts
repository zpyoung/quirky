import { expect, it } from 'vitest'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { makeWorktree } from '../../store-test-helpers'
import { preserveConcurrentUserEdits } from './fetched-worktree-merge'

const row = (fields: Partial<Worktree>) =>
  makeWorktree({ id: 'repo-1::/wt', repoId: 'repo-1', path: '/wt', ...fields })

const merge = (started: Partial<Worktree>, latest: Partial<Worktree>, listed: Partial<Worktree>) =>
  preserveConcurrentUserEdits([row(listed)], [row(started)], [row(latest)], () => true)[0]

it.each([
  ['a pin', { isPinned: false }, { isPinned: true }],
  ['an unpin', { isPinned: true }, { isPinned: false }],
  ['a status', { workspaceStatus: 'in-progress' }, { workspaceStatus: 'completed' }],
  [
    'a manual move out of merged Done',
    { workspaceStatus: 'in-progress', workspaceStatusReviewOverride: null },
    { workspaceStatus: 'in-progress', workspaceStatusReviewOverride: 'merged-revision' }
  ],
  ['a comment', { comment: '' }, { comment: 'Waiting on review' }],
  ['an archive', { isArchived: false }, { isArchived: true }]
])('keeps %s made while an older listing was in flight', (_edit, before, after) => {
  expect(merge(before, after, before)).toMatchObject(after)
})

it('takes a change another client made', () => {
  expect(merge({ isPinned: false }, { isPinned: false }, { isPinned: true })?.isPinned).toBe(true)
})

it('takes a newer status than either the window or the request knew', () => {
  expect(
    merge(
      { workspaceStatus: 'todo' },
      { workspaceStatus: 'in-progress' },
      { workspaceStatus: 'completed' }
    )?.workspaceStatus
  ).toBe('completed')
})
