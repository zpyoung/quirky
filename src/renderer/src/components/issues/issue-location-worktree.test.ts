import { describe, expect, it } from 'vitest'
import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import type { IssueRecord } from '../../../../shared/issues/issue-types'
import { makeWorktree, TEST_REPO } from '../../store/slices/worktrees-slice-test-fixtures'
import { resolveIssueLocationWorktreeId } from './issue-location-worktree'

const OTHER_REPO = { ...TEST_REPO, id: 'repo2', path: '/repo2' }
const worktrees = [
  makeWorktree({ id: 'repo1::/a', repoId: 'repo1' }),
  makeWorktree({ id: 'repo2::/b', repoId: 'repo2' })
]

function stateWith(activeWorktreeId: string | null) {
  return {
    repos: [TEST_REPO, OTHER_REPO],
    worktreesByRepo: { repo1: [worktrees[0]], repo2: [worktrees[1]] },
    activeWorktreeId,
    getKnownWorktreeById: (id: string) => worktrees.find((worktree) => worktree.id === id)
  }
}

function humanIssue(projectKey: string): IssueRecord {
  return {
    uid: 'u1',
    id: 'QRK-1',
    projectKey,
    number: 1,
    kind: 'bug',
    title: 'x',
    description: '',
    status: 'backlog',
    cancelReason: null,
    priority: 'none',
    labels: [],
    location: { path: 'src/a.ts', line: 3 },
    relations: [],
    linkedWork: [],
    filedBy: { kind: 'human' },
    workedBy: null,
    aliases: [],
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    lastTouchedAt: 0
  }
}

describe('resolveIssueLocationWorktreeId', () => {
  const projectKey = `project:${getProjectIdentityKey(TEST_REPO)}`

  it('ignores an active worktree of another project', () => {
    expect(resolveIssueLocationWorktreeId(humanIssue(projectKey), stateWith('repo2::/b'))).toBe(
      'repo1::/a'
    )
  })

  it('returns null when the issue project has no workspace here', () => {
    expect(
      resolveIssueLocationWorktreeId(humanIssue('project:unknown'), stateWith('repo2::/b'))
    ).toBeNull()
  })
})
