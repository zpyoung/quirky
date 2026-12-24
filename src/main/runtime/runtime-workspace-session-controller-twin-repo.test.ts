import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../shared/constants'
import type { ExecutionHostId } from '../../shared/execution-host'
import {
  LOCAL_ROW,
  RUNTIME_ROW,
  SSH_ROW,
  TWIN_REPO_HOST_CASES,
  TWIN_WORKTREE_ID,
  twinPartitionSessions,
  type TwinCatalogRow,
  type TwinRepoRow
} from '../../shared/twin-repo-host-routing.test-fixture'
import { RuntimeWorkspaceSessionController } from './runtime-workspace-session-controller'

type Setup = {
  repos: TwinRepoRow[]
  catalog?: TwinCatalogRow[] | null
  saved?: ExecutionHostId[]
  staleOn?: ExecutionHostId[]
}

function controllerFor({ repos, catalog = null, saved = [], staleOn = [] }: Setup) {
  const sessions = twinPartitionSessions(saved, staleOn)
  const getRepos = vi.fn(() => repos)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only repos, folder workspaces and workspace sessions.
  const store = {
    getRepos,
    getRepo: (id: string) => repos.find((row) => row.id === id),
    getFolderWorkspaces: () => [],
    getWorkspaceSessionHostIds: () => [...sessions.keys()],
    getWorkspaceSession: (hostId: ExecutionHostId) =>
      sessions.get(hostId) ?? getDefaultWorkspaceSession()
  } as never
  const controller = new RuntimeWorkspaceSessionController({
    getStore: () => store,
    resolveFolderConnectionId: () => null,
    hasRuntimeOwnedPtyCandidate: () => false,
    getCachedWorktrees: () => catalog
  })
  return { controller, sessions, getRepos }
}

// The window's save routing is checked against the same table in workspace-session-twin-repo-host.test.ts.
describe('routing a repo id registered on two hosts', () => {
  it.each(TWIN_REPO_HOST_CASES)('$name', ({ repos, catalog, saved, staleOn, expected }) => {
    const { controller } = controllerFor({ repos, catalog, saved, staleOn })
    expect(controller.tryGetHostId(TWIN_WORKTREE_ID)).toBe(expected)
  })

  it.each<[string, TwinRepoRow, ExecutionHostId]>([
    ['local', LOCAL_ROW, 'local'],
    ['SSH', SSH_ROW, 'ssh:box'],
    ['runtime', RUNTIME_ROW, 'runtime:env-1']
  ])('leaves a %s-only repo on its own host', (_label, row, expected) => {
    expect(controllerFor({ repos: [row] }).controller.tryGetHostId(TWIN_WORKTREE_ID)).toBe(expected)
  })

  it('hydrates a twin worktree from the partition the router picks, not the last repo row', () => {
    const { controller, sessions } = controllerFor({
      repos: [RUNTIME_ROW, LOCAL_ROW],
      saved: ['runtime:env-1']
    })
    expect(controller.getHydrationTargets(true).get(TWIN_WORKTREE_ID)).toBe(
      sessions.get('runtime:env-1')
    )
  })

  it.each(['global-floating-terminal', 'removed-repo::/work/api'])(
    'routes %s without reading the repo inventory',
    (worktreeId) => {
      const { controller, getRepos } = controllerFor({ repos: [RUNTIME_ROW, LOCAL_ROW] })
      expect(controller.tryGetHostId(worktreeId)).toBe('local')
      expect(getRepos).not.toHaveBeenCalled()
    }
  )

  it('reads the repo inventory once per hydration pass, not once per saved worktree', () => {
    const { controller, getRepos } = controllerFor({
      repos: [RUNTIME_ROW, LOCAL_ROW],
      saved: ['runtime:env-1', 'local']
    })
    controller.getHydrationTargets(true)
    expect(getRepos).toHaveBeenCalledTimes(1)
  })
})
