import { getWorkspaceCleanupCandidateIdentity } from '../../../../shared/workspace-cleanup-host-identity'
import { describe, expect, it, vi } from 'vitest'
import {
  NOW,
  WORKTREE_ID,
  createCleanupTestStore,
  installWorkspaceCleanupApi,
  makeCandidate
} from './workspace-cleanup-slice-test-harness'

describe('workspace cleanup removal verification', () => {
  it.each([null, NOW])(
    'fails closed when git evidence is unavailable with checkedAt=%s',
    async (checkedAt) => {
      const candidate = makeCandidate({
        executionHostId: 'local',
        blockers: ['git-status-error'],
        git: {
          clean: null,
          upstreamAhead: null,
          upstreamBehind: null,
          checkedAt
        }
      })
      installWorkspaceCleanupApi(
        vi.fn().mockResolvedValue({
          scannedAt: NOW,
          candidates: [candidate],
          errors: []
        })
      )
      const removeWorktree = vi.fn().mockResolvedValue({ ok: true })
      const store = createCleanupTestStore(removeWorktree)

      const result = await store.getState().removeWorkspaceCleanupCandidates([WORKTREE_ID], {
        approvedCandidates: [candidate]
      })

      expect(result.failures).toEqual([
        expect.objectContaining({
          worktreeId: WORKTREE_ID,
          message: expect.stringContaining("couldn't check this workspace's git status")
        })
      ])
      expect(removeWorktree).not.toHaveBeenCalled()
    }
  )

  it('scopes repo-level scan failures to their execution host', async () => {
    const local = makeCandidate({ executionHostId: 'local' })
    const remote = makeCandidate({
      executionHostId: 'ssh:remote',
      displayName: 'remote'
    })
    installWorkspaceCleanupApi(
      vi.fn().mockResolvedValue({
        scannedAt: NOW,
        candidates: [local],
        errors: [
          {
            repoId: local.repoId,
            repoName: local.repoName,
            executionHostId: 'ssh:remote',
            message: 'Git could not list worktrees.'
          }
        ]
      })
    )
    const removeWorktree = vi.fn().mockResolvedValue({ ok: true })
    const store = createCleanupTestStore(removeWorktree)

    const result = await store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID, WORKTREE_ID], {
        approvedCandidates: [local, remote]
      })

    expect(result.removedIdentities).toEqual([getWorkspaceCleanupCandidateIdentity(local)])
    expect(result.failures).toEqual([
      expect.objectContaining({
        executionHostId: 'ssh:remote',
        displayName: 'remote'
      })
    ])
    expect(removeWorktree).toHaveBeenCalledTimes(1)
  })

  it('fails every same-repo host when an older peer omits the error host', async () => {
    const local = makeCandidate({ executionHostId: 'local' })
    const remote = makeCandidate({
      executionHostId: 'ssh:remote',
      displayName: 'remote'
    })
    installWorkspaceCleanupApi(
      vi.fn().mockResolvedValue({
        scannedAt: NOW,
        candidates: [local, remote],
        errors: [
          {
            repoId: local.repoId,
            repoName: local.repoName,
            message: 'Git could not list worktrees.'
          }
        ]
      })
    )
    const removeWorktree = vi.fn().mockResolvedValue({ ok: true })
    const store = createCleanupTestStore(removeWorktree)

    const result = await store
      .getState()
      .removeWorkspaceCleanupCandidates([WORKTREE_ID, WORKTREE_ID], {
        approvedCandidates: [local, remote]
      })

    expect(result.failures).toHaveLength(2)
    expect(
      result.failures.every((failure) => failure.message.includes('older connected peer'))
    ).toBe(true)
    expect(removeWorktree).not.toHaveBeenCalled()
  })

  it.each([undefined, null])(
    'refuses clean evidence without commit verification (%s) even if it has a legacy receipt',
    async (unpushedCommitCount) => {
      const current = makeCandidate()
      const older = { ...current, git: { ...current.git, unpushedCommitCount } }
      installWorkspaceCleanupApi(
        vi.fn().mockResolvedValue({ scannedAt: NOW, candidates: [older], errors: [] })
      )
      const removeWorktree = vi.fn()
      const store = createCleanupTestStore(removeWorktree)

      const result = await store.getState().removeWorkspaceCleanupCandidates([WORKTREE_ID], {
        approvedCandidates: [older]
      })

      expect(result.removedIds).toEqual([])
      expect(result.failures).toEqual([
        expect.objectContaining({
          message: expect.stringContaining('verified review from the owning host')
        })
      ])
      expect(removeWorktree).not.toHaveBeenCalled()
    }
  )

  it('requires recorded approval even when a fresh id-only request only finds pushed commits', async () => {
    const candidate = makeCandidate()
    installWorkspaceCleanupApi(
      vi.fn().mockResolvedValue({
        scannedAt: NOW,
        candidates: [candidate],
        errors: []
      })
    )
    const removeWorktree = vi.fn().mockResolvedValue({ ok: true })
    const store = createCleanupTestStore(removeWorktree)

    const result = await store.getState().removeWorkspaceCleanupCandidates([WORKTREE_ID])

    expect(result.failures).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('needs a verified review from the owning host')
      })
    ])
    expect(removeWorktree).not.toHaveBeenCalled()
  })

  it.each([
    ['dismissed', makeCandidate({ executionHostId: 'local', blockers: ['dismissed'] })],
    ['recently active', makeCandidate({ executionHostId: 'local', reasons: [] })]
  ])('removes an explicitly selected %s row', async (_label, approvedCandidate) => {
    const freshCandidate = makeCandidate({
      ...approvedCandidate,
      blockers: approvedCandidate.blockers.filter((blocker) => blocker !== 'dismissed')
    })
    installWorkspaceCleanupApi(
      vi.fn().mockResolvedValue({
        scannedAt: NOW,
        candidates: [freshCandidate],
        errors: []
      })
    )
    const removeWorktree = vi.fn().mockResolvedValue({ ok: true })
    const store = createCleanupTestStore(removeWorktree)

    const result = await store.getState().removeWorkspaceCleanupCandidates([WORKTREE_ID], {
      approvedCandidates: [approvedCandidate]
    })

    expect(result.removedIds).toEqual([WORKTREE_ID])
    expect(removeWorktree).toHaveBeenCalledTimes(1)
  })
})
