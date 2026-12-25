import {
  closeTestStores,
  testState,
  createStore,
  readDataFile,
  writeDataFile,
  makeRepo,
  makeTerminalTab
} from './persistence-test-harness'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { getDefaultWorkspaceSession } from '../shared/constants'
import type { WorkspaceSessionState } from '../shared/workspace-session-state-types'

vi.mock('./ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: vi.fn(),
  sshConfigHostsToTargets: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const REPO = 'repo-a'
const OTHER_REPO = 'repo-b'
const WORKTREE = `${REPO}::/work/a`
const LEAF = '11111111-1111-4111-8111-111111111111'

/** An older build's save: the terminal is named on the tab, its one pane binds nothing. */
function tabLevelOnly(): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKTREE]: [makeTerminalTab({ id: 'tab-a', ptyId: 'pty-a', worktreeId: WORKTREE })]
    },
    terminalLayoutsByTabId: {
      'tab-a': { root: { type: 'leaf', leafId: LEAF }, activeLeafId: LEAF, expandedLeafId: null }
    },
    activeWorktreeIdsOnShutdown: [WORKTREE]
  }
}

function loadStore(session = tabLevelOnly()): ReturnType<typeof createStore> {
  writeDataFile({
    schemaVersion: 1,
    repos: [makeRepo({ id: REPO, path: '/work/a' }), makeRepo({ id: OTHER_REPO, path: '/work/b' })],
    worktreeMeta: {},
    workspaceSession: session
  })
  return createStore()
}

function loadStored(session?: WorkspaceSessionState): WorkspaceSessionState {
  return loadStore(session).getWorkspaceSession()
}

function removeOtherRepo(store: ReturnType<typeof createStore>): void {
  store.removeProjectForHost(store.getRepo(OTHER_REPO)!)
}

describe("main's Store load binds a tab's own terminal to its unbound pane", () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'quirky-tab-terminal-binding-load-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it("binds the tab's terminal to its unbound pane", () => {
    expect(loadStored().terminalLayoutsByTabId['tab-a']?.ptyIdsByLeafId).toEqual({
      [LEAF]: 'pty-a'
    })
  })

  it("after the load purge, so a dropped workspace's pane cannot hold the terminal", () => {
    const session = tabLevelOnly()
    const gone = 'legacy-bare-key'
    session.tabsByWorktree[gone] = [makeTerminalTab({ id: 'tab-gone', worktreeId: gone })]
    session.terminalLayoutsByTabId['tab-gone'] = {
      root: { type: 'leaf', leafId: LEAF.replace(/1/g, '2') },
      activeLeafId: LEAF.replace(/1/g, '2'),
      expandedLeafId: null,
      ptyIdsByLeafId: { [LEAF.replace(/1/g, '2')]: 'pty-a' }
    }
    const loaded = loadStored(session)
    expect(Object.keys(loaded.tabsByWorktree)).toEqual([WORKTREE])
    expect(loaded.terminalLayoutsByTabId['tab-a']?.ptyIdsByLeafId).toEqual({ [LEAF]: 'pty-a' })
  })

  it('lists projects as removed, added and reordered after the repair', () => {
    const store = loadStore()
    const repoIds = () => store.getRepos().map((repo) => repo.id)
    const projectIds = () => store.getProjects().map((project) => project.id)

    removeOtherRepo(store)
    expect(repoIds()).toEqual([REPO])
    expect(projectIds()).toEqual([`repo:${REPO}`])

    store.addRepo(makeRepo({ id: 'repo-c', path: '/work/c' }))
    expect(repoIds()).toEqual([REPO, 'repo-c'])
    expect(store.getRepo('repo-c')?.path).toBe('/work/c')
    expect(projectIds()).toEqual([`repo:${REPO}`, 'repo:repo-c'])

    store.reorderRepos(['repo-c', REPO])
    expect(repoIds()).toEqual(['repo-c', REPO])
  })

  it('saves a project host setup created after the repair and a project removal', () => {
    const store = loadStore()
    removeOtherRepo(store)
    store.createProjectHostSetup({
      projectId: `repo:${REPO}`,
      hostId: 'ssh:box',
      setupId: 'setup-box'
    })
    store.flushOrThrow()
    expect(readDataFile()).toMatchObject({
      projectHostSetups: [{ repoId: REPO }, { id: 'setup-box', hostId: 'ssh:box' }]
    })
  })
})
