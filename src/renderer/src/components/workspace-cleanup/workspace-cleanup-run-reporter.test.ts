// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup-removal'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../shared/workspace-cleanup-host-identity'
import { makeCandidate } from './workspace-cleanup-presentation-fixtures'
import { createWorkspaceCleanupRunReporter } from './workspace-cleanup-run-reporter'
import { useWorkspaceCleanupRunStore } from './workspace-cleanup-run-store'

const store = useWorkspaceCleanupRunStore.getState

afterEach(() => store().dismissRun())

it('keeps a retry active when the old batch settles same-ID rows on two hosts', () => {
  const local = makeCandidate({ executionHostId: 'local' })
  const remote = makeCandidate({ executionHostId: 'ssh:builder' })
  const localIdentity = getWorkspaceCleanupCandidateIdentity(local)
  const remoteFailure: WorkspaceCleanupFailure = {
    worktreeId: remote.worktreeId,
    executionHostId: remote.executionHostId,
    displayName: remote.displayName,
    message: 'Could not check the remote checkout',
    canDeleteAnyway: true
  }
  const initial = createWorkspaceCleanupRunReporter(store().startRun([remote, local]))
  initial.onRowFailed(remoteFailure)
  const retry = createWorkspaceCleanupRunReporter(store().beginRowRetry(remote))

  initial.onResult({
    removedIds: [local.worktreeId],
    removedIdentities: [localIdentity],
    failures: [remoteFailure]
  })
  expect(store().run?.rows.map(({ status }) => status)).toEqual(['deleting', 'deleted'])

  retry.onResult({
    removedIds: [remote.worktreeId],
    removedIdentities: [getWorkspaceCleanupCandidateIdentity(remote)],
    failures: []
  })
  expect(store().run?.rows.map(({ status }) => status)).toEqual(['deleted', 'deleted'])
})
