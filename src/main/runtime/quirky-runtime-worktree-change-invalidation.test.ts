// A headless host never loads `ipc/worktrees`, the desktop module that registers the scan-generation
// bump, so this suite deliberately does not import it: the runtime itself must make a worktree change
// reach the generation its listing witnesses and the scan cache that listing reads through.
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import type { DetectedWorktreeListResult } from '../../shared/worktree/types'

const electronMocks = vi.hoisted(() => {
  const ipcMain = {
    on: vi.fn(() => ipcMain),
    removeListener: vi.fn(() => ipcMain),
    emit: vi.fn(() => true)
  }
  return {
    BrowserWindow: { fromId: vi.fn((): unknown => null) },
    webContents: { fromId: vi.fn((): unknown => null) },
    ipcMain,
    app: { getPath: vi.fn(() => '/tmp'), isPackaged: false }
  }
})
vi.mock('electron', () => electronMocks)

const listWorktreesStrictMock = vi.hoisted(() => vi.fn())
vi.mock('../git/worktree', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listWorktreesStrict: listWorktreesStrictMock
}))

vi.mock('./repo-worktree-admin-fingerprint', () => ({
  readRepoWorktreeAdminFingerprint: vi.fn(async () => null)
}))

import { QuirkyRuntimeService } from './quirky-runtime'
import { runWorktreeChangeInvalidators } from '../ipc/worktree-change-invalidators'
import { getLocalWorktreeScanGeneration } from '../local-worktree-scan-generation'

const REPO_ID = 'repo-local'
const REPO_PATH = '/Users/me/dev/app'
const CREATED_PATH = '/Users/me/dev/app-created'

const repo: Repo = {
  id: REPO_ID,
  path: REPO_PATH,
  displayName: 'app',
  badgeColor: 'blue',
  addedAt: 1
}

function row(path: string) {
  return { path, head: 'abc', branch: 'main', isBare: false, isMainWorktree: path === REPO_PATH }
}

function makeStore() {
  return {
    getRepo: (id: string) => (id === REPO_ID ? repo : undefined),
    getRepos: () => [repo],
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: vi.fn(),
    removeWorktreeMeta: () => {},
    getAllWorktreeLineage: () => ({}),
    getAllWorkspaceLineage: () => ({}),
    removeWorktreeLineage: vi.fn(),
    removeWorkspaceLineage: vi.fn(),
    getSettings: () => ({
      workspaceDir: '/tmp/workspaces',
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'none',
      branchPrefixCustom: ''
    }),
    getProjects: () => []
  }
}

function makeRuntimeService(): QuirkyRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every store member the local listing reaches is supplied above.
  return new QuirkyRuntimeService(makeStore() as never)
}

function makeRuntime(): () => Promise<DetectedWorktreeListResult> {
  const runtime = makeRuntimeService()
  return () => runtime.listDetectedManagedWorktrees(`id:${REPO_ID}`)
}

describe('runtime worktree change invalidation', () => {
  beforeEach(() => {
    listWorktreesStrictMock.mockReset()
    listWorktreesStrictMock.mockResolvedValue([row(REPO_PATH)])
  })

  it('moves the scan generation the runtime listing witnesses', () => {
    makeRuntime()
    const before = getLocalWorktreeScanGeneration(REPO_ID)

    runWorktreeChangeInvalidators(REPO_ID)

    expect(getLocalWorktreeScanGeneration(REPO_ID)).not.toBe(before)
  })

  it('bumps that generation from the change event the runtime itself sends, with no window notifier attached', () => {
    const runtime = makeRuntimeService()
    const before = getLocalWorktreeScanGeneration(REPO_ID)

    runtime.notifyBranchRenamed(REPO_ID)

    expect(getLocalWorktreeScanGeneration(REPO_ID)).not.toBe(before)
  })

  it('clears the runtime scan cache so the next listing scans again', async () => {
    const list = makeRuntime()

    await list()
    await list()
    expect(listWorktreesStrictMock).toHaveBeenCalledTimes(1)

    runWorktreeChangeInvalidators(REPO_ID)
    await list()
    expect(listWorktreesStrictMock).toHaveBeenCalledTimes(2)
  })

  it('tells paired clients to re-list once when the window finds a checkout the cached scan lacks', async () => {
    const runtime = makeRuntimeService()
    const events: string[] = []
    runtime.onClientEvent((event) => events.push(event.type))
    const list = () => runtime.listDetectedManagedWorktrees(`id:${REPO_ID}`)
    const before = await list()
    runtime.noteWindowWorktreeListing(before)
    expect(events).toEqual([])

    const [main] = before.worktrees
    if (!main) {
      throw new Error('the seeded checkout was not listed')
    }
    const windowListing = { ...before, worktrees: [main, { ...main, path: CREATED_PATH }] }
    listWorktreesStrictMock.mockResolvedValue([row(REPO_PATH), row(CREATED_PATH)])
    runtime.noteWindowWorktreeListing(windowListing)
    expect(events).toEqual(['worktreesChanged'])

    const after = await list()
    expect(after.worktrees.map((worktree) => worktree.path).sort()).toEqual([
      REPO_PATH,
      CREATED_PATH
    ])
    runtime.noteWindowWorktreeListing(windowListing)
    expect(events).toEqual(['worktreesChanged'])
  })

  it('re-lists a scan a worktree change overtook and publishes the rows that include the change', async () => {
    const list = makeRuntime()
    listWorktreesStrictMock
      .mockImplementationOnce(async () => {
        // The worktree becomes listable while this scan is in flight.
        runWorktreeChangeInvalidators(REPO_ID)
        return [row(REPO_PATH)]
      })
      .mockResolvedValueOnce([row(REPO_PATH), row(CREATED_PATH)])

    const result = await list()

    expect(listWorktreesStrictMock).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ authoritative: true, source: 'git' })
    expect(result.worktrees.map((worktree) => worktree.path).sort()).toEqual([
      REPO_PATH,
      CREATED_PATH
    ])
  })

  it('finds a checkout made outside Quirky since the last scan, without rescanning per call for a leftover folder', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'quirky-unlisted-checkout-')))
    const clock = vi.spyOn(Date, 'now')
    onTestFinished(async () => {
      clock.mockRestore()
      await rm(dir, { recursive: true, force: true })
    })
    const created = join(dir, 'created')
    const leftover = join(dir, 'leftover')
    await mkdir(created)
    await mkdir(leftover)
    const scannedAt = Date.now()
    clock.mockReturnValue(scannedAt)
    const runtime = makeRuntimeService()
    await runtime.listDetectedManagedWorktrees(`id:${REPO_ID}`)
    listWorktreesStrictMock.mockResolvedValue([row(REPO_PATH), row(created)])
    clock.mockReturnValue(scannedAt + 2_000)

    const shown = await runtime.showManagedWorktree(`id:${REPO_ID}::${created}`)
    expect(shown.path).toBe(created)

    const scans = listWorktreesStrictMock.mock.calls.length
    for (let call = 0; call < 2; call += 1) {
      await expect(runtime.showManagedWorktree(`id:${REPO_ID}::${leftover}`)).rejects.toThrow(
        'selector_not_found'
      )
    }
    expect(listWorktreesStrictMock).toHaveBeenCalledTimes(scans)
  })
})
