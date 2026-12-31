import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { openProjectRepository } from '../lib/open-project-repository'
import { useAppStore } from '../store'
import { makeWorktree, TEST_REPO } from '../store/slices/worktrees-slice-test-fixtures'
import {
  flushMicrotasks,
  HOST,
  installRuntimeTransport,
  OTHER,
  pendingCreates,
  publishHostSnapshot,
  resetHostPages,
  runtimeStatusesFor,
  seedPairedWorktree,
  wrapperForRemotePage
} from './web-runtime-browser-creation-placement-test-rig'
import type * as SnapshotModule from './web-runtime-session-snapshot'
import { resetWebSessionBrowserPlacementsForTests } from './web-session-browser-placement'
import { ENV, resetWebSessionTabsSyncTestState, WT } from './web-session-tabs-sync-test-harness'

vi.mock('./web-runtime-session-snapshot', async (importOriginal) => ({
  ...(await importOriginal<typeof SnapshotModule>()),
  refreshWebRuntimeSessionTabsSnapshot: vi.fn(async () => publishHostSnapshot())
}))

const url = 'https://github.com/team/repo'
const project = {
  ...TEST_REPO,
  id: 'repo',
  executionHostId: HOST,
  repositoryHomepages: [{ remoteName: 'origin', provider: 'github' as const, url }]
}

beforeEach(() => {
  resetWebSessionTabsSyncTestState()
  resetWebSessionBrowserPlacementsForTests()
  resetHostPages()
  seedPairedWorktree()
  useAppStore.setState({
    repos: [project],
    worktreesByRepo: {
      repo: [makeWorktree({ id: WT, repoId: 'repo', hostId: HOST, runtimeOwnerEnvironmentId: ENV })]
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

it('unwinds the staged tab without a create RPC when the project runtime loses browser eligibility during preparation', async () => {
  const call = installRuntimeTransport()
  const placement = Promise.withResolvers<{ kind: 'server' }>()
  vi.mocked(window.api.runtimeEnvironments.prepareBrowserClientHostPlacement).mockReturnValue(
    placement.promise
  )
  const opening = openProjectRepository(project, url)
  const failure = expect(opening).rejects.toThrow('Workspace browser unavailable')
  await flushMicrotasks()
  expect(useAppStore.getState().browserTabsByWorktree[WT]).toHaveLength(4)
  useAppStore.setState({ runtimeStatusByEnvironmentId: runtimeStatusesFor([]) })
  placement.resolve({ kind: 'server' })
  await failure
  expect(call).not.toHaveBeenCalled()
  expect(useAppStore.getState().browserTabsByWorktree[WT]).toHaveLength(3)
  expect(useAppStore.getState().activeBrowserTabIdByWorktree[WT]).toBe(OTHER.workspaceId)
})

it('does not reveal or close the snapshot-owned page when a homepage vanishes during tabCreate', async () => {
  const call = installRuntimeTransport()
  const opening = openProjectRepository(project, url)
  const failure = expect(opening).rejects.toThrow('Workspace browser unavailable')
  await flushMicrotasks()
  expect(pendingCreates).toHaveLength(1)
  useAppStore.setState({ repos: [{ ...project, repositoryHomepages: [] }] })
  pendingCreates[0]!.resolve('published-homepage')
  await failure
  expect(wrapperForRemotePage('published-homepage')).toBeDefined()
  expect(call.mock.calls.map(([request]) => request.method)).toEqual(['browser.tabCreate'])
  expect(useAppStore.getState().activeBrowserTabIdByWorktree[WT]).toBe(OTHER.workspaceId)
})
