import { expect, it } from 'vitest'
import { makeWorktree } from '../../store-test-helpers'
import { preserveConcurrentPin } from './fetched-worktree-merge'

const row = (isPinned: boolean) =>
  makeWorktree({ id: 'repo-1::/wt', repoId: 'repo-1', path: '/wt', isPinned })

it.each([
  ['keeps a pin made while an older listing was in flight', false, true, false, true],
  ['keeps an unpin made while an older listing was in flight', true, false, true, false],
  ['takes a pin another client made', false, false, true, true]
] as const)('%s', (_case, started, latest, listed, expected) => {
  const [merged] = preserveConcurrentPin([row(listed)], [row(started)], [row(latest)], () => true)
  expect(merged?.isPinned).toBe(expected)
})
