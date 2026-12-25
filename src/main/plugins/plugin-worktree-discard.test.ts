import { existsSync } from 'node:fs'
import { appendFile, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceDiscardParams } from '../../shared/plugins/workspace-discard'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { writeWorktreeRemovalRecords } from '../worktree-removal-records'
import { createRepo, git, makeTempDir, removeTempDirs } from './snapshot-repo-fixtures'

const running = vi.hoisted(() => ({
  chats: [] as { sessionId: string; workspaceId: string; ended: boolean }[],
  terminals: [] as { id: string; worktreeId: string; cwd?: string }[],
  terminalsKnown: true
}))

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir, isPackaged: false },
  BrowserWindow: { fromId: () => null, getAllWindows: () => [] },
  webContents: { fromId: () => null },
  ipcMain: { on: () => {}, removeListener: () => {} }
}))
vi.mock(
  '../native-chat/agent-session-wire/structured-agent-session-registry',
  async (importOriginal) => {
    const records = () =>
      running.chats.map(({ sessionId, workspaceId, ended }) => ({
        sessionId,
        provider: 'claude',
        location: { executionHostId: 'local', workspaceId },
        lease: ended
          ? { claimStatus: 'released', deathEvidence: { kind: 'exit-observed' } }
          : { claimStatus: 'live', deathEvidence: null }
      }))
    const host = {
      deps: {
        store: {
          listRecords: records,
          getRecord: (id: string) => records().find((record) => record.sessionId === id),
          getSessionTabId: () => null
        },
        logger: { warn: () => {} }
      },
      hasSession: (id: string) =>
        running.chats.some((chat) => chat.sessionId === id && !chat.ended),
      getPersistedVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] })
    }
    return { ...(await importOriginal<object>()), getStructuredAgentSessionHost: () => host }
  }
)

const { QuirkyRuntimeService } = await import('../runtime/quirky-runtime')
const { _resetPendingWorktreeRemovalsForTests, loadWorktreeRemovalRecords } =
  await import('../worktree-background-removal')
const { workspacesOwner } = await import('./plugin-workspaces-owner')

const PLUGIN = 'lab.trials'
const PROJECT = 'project:p1'
let store: ReturnType<typeof createStore>
let repoDir: string
const spawned = vi.fn(async () => ({ id: 'pty-spawned' }))

function startHost() {
  const listProcesses = async () => {
    if (!running.terminalsKnown) {
      throw new Error('daemon unreachable')
    }
    return running.terminals.map(({ id, worktreeId, cwd = '/' }) => ({
      id,
      worktreeId,
      cwd,
      title: 'zsh'
    }))
  }
  const runtime = new QuirkyRuntimeService(store, undefined, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths only list and stop processes.
    getLocalProvider: () => ({ listProcesses, shutdown: async () => {} }) as never
  })
  runtime.ensureStructuredAgentSessionHost = async () => {}
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async () => true,
    getForegroundProcess: async () => null,
    listProcesses,
    spawn: spawned
  })
  return { runtime, owner: workspacesOwner(store, runtime, testState.dir) }
}

let host: ReturnType<typeof startHost>

beforeEach(async () => {
  spawned.mockClear()
  Object.assign(running, { chats: [], terminals: [], terminalsKnown: true })
  testState.dir = await realpath(await makeTempDir('quirky-discard-profile-'))
  repoDir = await realpath((await createRepo()).repoDir)
  store = createStore()
  store.updateSettings({ workspaceDir: join(testState.dir, 'worktrees') })
  store.addRepo({ id: 'repo-1', path: repoDir, displayName: 'app', badgeColor: '#000', addedAt: 1 })
  host = startHost()
})

afterEach(async () => {
  _resetPendingWorktreeRemovalsForTests()
  await closeTestStores()
  await removeTempDirs()
})

async function makeTrial(branch = 'trial-1', pluginKey = PLUGIN, baseRef = 'main') {
  const made = await host.owner.createBareWorktree(pluginKey, {
    operationId: `make-${branch}`,
    projectKey: PROJECT,
    repoId: 'repo-1',
    branch,
    baseRef
  })
  if (made.status !== 'created') {
    throw new Error(made.reason)
  }
  return made
}

function preview(workspaceId: string, pluginKey = PLUGIN) {
  return host.owner.discardPreview(pluginKey, { projectKey: PROJECT, workspaceId })
}

async function discardInput(
  workspaceId: string,
  deleteBranch = false
): Promise<WorkspaceDiscardParams> {
  const seen = await preview(workspaceId)
  if (seen.status !== 'ready') {
    throw new Error(`${seen.code}: ${seen.reason}`)
  }
  return {
    operationId: 'discard-1',
    projectKey: PROJECT,
    workspaceId,
    expectedHeadOid: seen.headOid,
    expectedChangeDigest: seen.changeDigest,
    deleteBranch
  }
}

async function commitTrial(path: string): Promise<string> {
  await writeFile(join(path, 'app.txt'), 'trial result\n')
  await git(path, ['commit', '-am', 'trial'])
  return git(path, ['rev-parse', 'HEAD'])
}

const branches = () => git(repoDir, ['branch', '--format=%(refname:short)'])

describe('workspaces.createBareWorktree', () => {
  it('holds only what Git checks out and starts nothing, unlike createWorktree', async () => {
    await writeFile(join(repoDir, '.gitignore'), 'tools\ncache\n.env\n')
    await writeFile(join(repoDir, '.worktreeinclude'), '.env\n')
    await writeFile(
      join(repoDir, 'quirky.yaml'),
      'worktree:\n  sharedDirectories:\n    - cache\ndefaultTabs:\n  - title: Server\n    command: ./serve\n'
    )
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'setup'])
    await mkdir(join(repoDir, 'tools'))
    await mkdir(join(repoDir, 'cache'))
    await writeFile(join(repoDir, '.env'), 'KEY=1\n')
    store.updateRepo({ id: 'repo-1' }, { symlinkPaths: ['tools'] })
    const extras = (path: string) =>
      ['tools', 'cache', '.env'].filter((name) => existsSync(join(path, name)))

    const bare = await makeTrial()
    expect(extras(bare.path)).toEqual([])
    expect(existsSync(join(bare.path, 'app.txt'))).toBe(true)
    expect(spawned).not.toHaveBeenCalled()

    const full = await host.owner.createWorktree(PLUGIN, {
      operationId: 'make-full',
      projectKey: PROJECT,
      repoId: 'repo-1',
      branch: 'full',
      baseRef: 'main'
    })
    expect(full.status === 'created' && extras(full.path)).toEqual(['tools', 'cache', '.env'])
    expect(spawned).toHaveBeenCalled()
  })

  it('refuses a folder project instead of making a second workspace on the same files', async () => {
    const path = await makeTempDir('quirky-folder-project-')
    store.addRepo({
      id: 'folder-1',
      path,
      displayName: 'notes',
      badgeColor: '#000',
      addedAt: 1,
      kind: 'folder'
    })
    await expect(
      host.owner.createBareWorktree(PLUGIN, {
        operationId: 'make-folder',
        projectKey: PROJECT,
        repoId: 'folder-1',
        branch: 'trial-1'
      })
    ).resolves.toMatchObject({ status: 'refused', code: 'creation_failed' })
  })

  it('does not hand a worktree with links to a repeat that asks for a bare one', async () => {
    const params = {
      operationId: 'make-1',
      projectKey: PROJECT,
      repoId: 'repo-1',
      branch: 'trial-1',
      baseRef: 'main'
    }
    const full = await host.owner.createWorktree(PLUGIN, params)
    await expect(host.owner.createWorktree(PLUGIN, params)).resolves.toEqual(full)
    await expect(host.owner.createBareWorktree(PLUGIN, params)).resolves.toMatchObject({
      status: 'refused',
      code: 'creation_failed'
    })
  })
})

describe('a create that a crash stopped', () => {
  const params = {
    operationId: 'make-1',
    projectKey: PROJECT,
    repoId: 'repo-1',
    branch: 'trial-1',
    baseRef: 'main'
  }
  const crashDuringCreate = async (didCreate: boolean) => {
    const create = host.runtime.createManagedWorktree.bind(host.runtime)
    const called = vi.fn()
    vi.spyOn(host.runtime, 'createManagedWorktree').mockImplementation(async (args) => {
      if (didCreate) {
        await create(args)
      }
      called()
      return new Promise(() => {})
    })
    void host.owner.createBareWorktree(PLUGIN, params)
    await vi.waitFor(() => expect(called).toHaveBeenCalled())
    host = startHost()
  }

  it('is found by the repeat, which can then discard it', async () => {
    await crashDuringCreate(true)
    const made = await host.owner.createBareWorktree(PLUGIN, params)
    expect(made.status).toBe('created')
    await expect(preview(made.status === 'created' ? made.workspaceId : '')).resolves.toMatchObject(
      { status: 'ready' }
    )
  })

  it('does not hand over a worktree the person made on that branch meanwhile', async () => {
    await crashDuringCreate(false)
    const mine = await host.runtime.createManagedWorktree({
      repoSelector: 'id:repo-1',
      name: 'trial-1',
      branchNameOverride: 'trial-1',
      baseBranch: 'main'
    })

    await expect(host.owner.createBareWorktree(PLUGIN, params)).resolves.toMatchObject({
      status: 'refused',
      code: 'branch_exists'
    })
    await expect(preview(mine.worktree.id)).resolves.toMatchObject({ code: 'not_owned' })
  })
})

describe('workspaces.discardWorktree', () => {
  it('removes a worktree with staged, unstaged, deleted and untracked changes', async () => {
    const trial = await makeTrial()
    await writeFile(join(trial.path, 'staged.txt'), 'new\n')
    await git(trial.path, ['add', 'staged.txt'])
    await writeFile(join(trial.path, 'untracked.txt'), 'new\n')
    await writeFile(join(trial.path, 'app.txt'), 'changed\n')
    await expect(preview(trial.workspaceId)).resolves.toMatchObject({
      status: 'ready',
      changedFiles: 3
    })

    const input = await discardInput(trial.workspaceId)
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toEqual({
      status: 'discarded',
      branchKept: null
    })
    expect(existsSync(trial.path)).toBe(false)
    await expect(git(repoDir, ['worktree', 'list'])).resolves.not.toContain('trial-1')
    // A repeat after a lost answer must not report a missing worktree.
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toEqual({
      status: 'discarded',
      branchKept: null
    })
  })

  it('keeps an unmerged branch and names it', async () => {
    const trial = await makeTrial()
    const head = await commitTrial(trial.path)

    await expect(
      host.owner.discardWorktree(PLUGIN, await discardInput(trial.workspaceId))
    ).resolves.toEqual({ status: 'discarded', branchKept: 'trial-1' })
    expect(existsSync(trial.path)).toBe(false)
    await expect(git(repoDir, ['rev-parse', 'trial-1'])).resolves.toBe(head)
  })

  it('deletes the unmerged branch when asked, but not one made again before a repeat', async () => {
    const trial = await makeTrial()
    const head = await commitTrial(trial.path)
    const input = await discardInput(trial.workspaceId, true)
    const discarded = { status: 'discarded', branchKept: null }

    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toEqual(discarded)
    await expect(branches()).resolves.toBe('main')

    await git(repoDir, ['branch', 'trial-1', head])
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toEqual(discarded)
    await expect(branches()).resolves.toContain('trial-1')
  })

  it('does not take a trial made from a remote branch for a pushed one', async () => {
    const remote = (await createRepo()).repoDir
    await git(repoDir, ['remote', 'add', 'origin', remote])
    await git(repoDir, ['fetch', 'origin'])
    const trial = await makeTrial('trial-1', PLUGIN, 'origin/main')
    await commitTrial(trial.path)

    await expect(
      host.owner.discardWorktree(PLUGIN, await discardInput(trial.workspaceId, true))
    ).resolves.toEqual({ status: 'discarded', branchKept: null })
    await expect(branches()).resolves.toBe('main')
  })

  it('keeps a branch that moved past the expected commit while the worktree was removed', async () => {
    const trial = await makeTrial()
    await commitTrial(trial.path)
    const input = await discardInput(trial.workspaceId, true)
    const remove = host.runtime.removeManagedWorktree.bind(host.runtime)
    vi.spyOn(host.runtime, 'removeManagedWorktree').mockImplementation(async (...args) => {
      const result = await remove(...args)
      const later = await git(repoDir, ['commit-tree', 'main^{tree}', '-p', 'trial-1', '-m', 'l'])
      await git(repoDir, ['update-ref', 'refs/heads/trial-1', later])
      return result
    })

    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toEqual({
      status: 'discarded',
      branchKept: 'trial-1'
    })
    await expect(branches()).resolves.toContain('trial-1')
  })

  it.each([
    [
      'the content of a file that was already changed',
      (path: string) => appendFile(join(path, 'app.txt'), 'more\n')
    ],
    [
      'the content of a file that was already untracked',
      (path: string) => writeFile(join(path, 'notes.txt'), 'edited\n')
    ],
    ['only the index', (path: string) => git(path, ['add', 'app.txt'])],
    ['the commit', (path: string) => git(path, ['commit', '-am', 'later'])]
  ])('refuses when %s changes after the preview', async (_what, change) => {
    const trial = await makeTrial()
    await writeFile(join(trial.path, 'app.txt'), 'changed\n')
    await writeFile(join(trial.path, 'notes.txt'), 'notes\n')
    const input = await discardInput(trial.workspaceId)
    await change(trial.path)

    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
      status: 'refused',
      code: 'changed'
    })
    expect(existsSync(trial.path)).toBe(true)
  })

  it('counts ignored files, reads a link as its text and refuses a nested repository', async () => {
    const trial = await makeTrial()
    await writeFile(join(trial.path, '.gitignore'), 'out\n')
    await mkdir(join(trial.path, 'out'))
    await writeFile(join(trial.path, 'out', 'a'), 'a')
    await symlink('/nowhere', join(trial.path, 'link'))
    await expect(preview(trial.workspaceId)).resolves.toMatchObject({
      changedFiles: 2,
      ignoredFiles: 1
    })

    await mkdir(join(trial.path, 'nested'))
    await git(join(trial.path, 'nested'), ['init'])
    await writeFile(join(trial.path, 'nested', 'work.txt'), 'unsaved\n')
    await expect(preview(trial.workspaceId)).resolves.toMatchObject({ code: 'unreadable' })
  })

  it('refuses a file that Git was told not to look at, but not one that sparse checkout left out', async () => {
    await git(repoDir, ['checkout', '-b', 'more'])
    await writeFile(join(repoDir, 'left-out.txt'), 'x\n')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'more'])
    await git(repoDir, ['checkout', 'main'])
    await git(repoDir, ['merge', 'more'])
    const trial = await makeTrial()
    await git(trial.path, ['update-index', '--skip-worktree', 'left-out.txt'])
    await rm(join(trial.path, 'left-out.txt'))
    await expect(preview(trial.workspaceId)).resolves.toMatchObject({ status: 'ready' })

    await git(trial.path, ['update-index', '--assume-unchanged', 'app.txt'])
    await writeFile(join(trial.path, 'app.txt'), 'hidden work\n')
    await expect(preview(trial.workspaceId)).resolves.toMatchObject({ code: 'unreadable' })
  })

  it('discards a checked-out submodule, but not one with commits that no remote has', async () => {
    const library = (await createRepo()).repoDir
    const allowFile = ['-c', 'protocol.file.allow=always']
    await git(repoDir, [...allowFile, 'submodule', 'add', library, 'library'])
    await git(repoDir, ['commit', '-m', 'library'])
    const trial = await makeTrial()
    await git(trial.path, [...allowFile, 'submodule', 'update', '--init'])
    const input = await discardInput(trial.workspaceId)

    const submodule = join(trial.path, 'library')
    const recorded = await git(submodule, ['rev-parse', 'HEAD'])
    await git(submodule, ['checkout', '-b', 'fix'])
    await commitTrial(submodule)
    await git(submodule, ['checkout', '--detach', recorded])
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
      code: 'unreadable'
    })

    await git(submodule, ['branch', '-D', 'fix'])
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
      status: 'discarded'
    })
    expect(existsSync(trial.path)).toBe(false)
  })

  it('leaves a worktree of the trial alone when it sits in an ignored folder', async () => {
    const trial = await makeTrial()
    const nested = join(trial.path, 'out', 'nested')
    await writeFile(join(trial.path, '.gitignore'), 'out\n')
    await git(trial.path, ['worktree', 'add', nested, '-b', 'nested'])
    await writeFile(join(nested, 'work.txt'), 'unsaved\n')

    await expect(
      host.owner.discardWorktree(PLUGIN, await discardInput(trial.workspaceId))
    ).resolves.toMatchObject({ code: 'removal_failed' })
    expect(existsSync(join(nested, 'work.txt'))).toBe(true)
  })

  it("refuses another plugin's worktree, one the person made and the main checkout", async () => {
    const other = await makeTrial('other', 'lab.other')
    const byHand = await host.runtime.createManagedWorktree({
      repoSelector: 'id:repo-1',
      name: 'by-hand',
      baseBranch: 'main'
    })
    for (const id of [other.workspaceId, byHand.worktree.id, `repo-1::${repoDir}`]) {
      await expect(preview(id)).resolves.toMatchObject({ code: 'not_owned' })
    }
  })

  it('refuses a worktree the person made again at the same path and branch', async () => {
    const trial = await makeTrial()
    await host.runtime.removeManagedWorktree(`id:${trial.workspaceId}`, {
      force: true,
      waitForBackgroundRemoval: true
    })
    const again = await host.runtime.createManagedWorktree({
      repoSelector: 'id:repo-1',
      name: 'trial-1',
      branchNameOverride: 'trial-1',
      baseBranch: 'main'
    })
    expect(again.worktree.id).toBe(trial.workspaceId)

    await expect(preview(trial.workspaceId)).resolves.toMatchObject({ code: 'not_owned' })
  })

  it('refuses while a terminal or chat runs there, or when that is unknown', async () => {
    const trial = await makeTrial()
    const input = await discardInput(trial.workspaceId)
    const refusedAsRunning = () =>
      expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
        code: 'active_sessions'
      })

    running.terminals = [{ id: 'pty-1', worktreeId: trial.workspaceId }]
    await refusedAsRunning()
    running.terminals = [{ id: 'pty-2', worktreeId: 'elsewhere', cwd: join(trial.path, 'src') }]
    await refusedAsRunning()
    running.terminals = []
    running.terminalsKnown = false
    await refusedAsRunning()
    running.terminalsKnown = true
    running.chats = [{ sessionId: 'chat-1', workspaceId: trial.workspaceId, ended: false }]
    await refusedAsRunning()
    expect(existsSync(trial.path)).toBe(true)

    running.chats[0].ended = true
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
      status: 'discarded'
    })
  })

  it.each([
    [
      'a terminal opens',
      'active_sessions',
      (id: string) => {
        running.terminals = [{ id: 'pty-late', worktreeId: id }]
      }
    ],
    [
      'a file changes',
      'changed',
      (id: string) => writeFile(join(id.slice(id.indexOf('::') + 2), 'late.txt'), 'late\n')
    ]
  ])('refuses when %s while the removal waits its turn', async (_what, code, act) => {
    const trial = await makeTrial()
    const input = await discardInput(trial.workspaceId)
    const acquire = host.runtime.acquireFileWatcherRemoval
    vi.spyOn(host.runtime, 'acquireFileWatcherRemoval').mockImplementation(async (...args) => {
      await act(trial.workspaceId)
      return acquire(...args)
    })

    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({ code })
    expect(existsSync(trial.path)).toBe(true)
    // The refusal leaves nothing behind that would block a later try.
    vi.mocked(host.runtime.acquireFileWatcherRemoval).mockImplementation(acquire)
    running.terminals = []
    await expect(
      host.owner.discardWorktree(PLUGIN, {
        ...(await discardInput(trial.workspaceId)),
        operationId: 'discard-2'
      })
    ).resolves.toMatchObject({ status: 'discarded' })
  })

  it.each([
    [
      'has a pull request',
      (id: string) =>
        store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { linkedPR: 7 })
    ],
    [
      'was pushed',
      () => git(repoDir, ['update-ref', 'refs/remotes/origin/trial-1', 'refs/heads/trial-1'])
    ],
    [
      'is locked',
      (id: string) => git(repoDir, ['worktree', 'lock', id.slice(id.indexOf('::') + 2)])
    ]
  ])('refuses a worktree that %s', async (_what, share) => {
    const trial = await makeTrial()
    const input = await discardInput(trial.workspaceId)
    await share(trial.workspaceId)

    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
      code: 'shared'
    })
    expect(existsSync(trial.path)).toBe(true)
  })

  it.each([
    ['before Git let go of the worktree', false],
    ['after Git removed it but before the answer was stored', true]
  ])('finishes a discard that a crash stopped %s', async (_when, removed) => {
    const trial = await makeTrial()
    await commitTrial(trial.path)
    const input = await discardInput(trial.workspaceId, true)
    vi.spyOn(host.runtime, 'removeManagedWorktree').mockImplementation(async () => {
      if (removed) {
        await git(repoDir, ['worktree', 'remove', '--force', trial.path])
      }
      return new Promise(() => {})
    })
    void host.owner.discardWorktree(PLUGIN, input)
    await vi.waitFor(async () => {
      const rows = await readFile(join(testState.dir, 'plugin-worktree-discards.json'), 'utf8')
      expect(rows).toContain('removing')
      expect(existsSync(trial.path)).toBe(!removed)
    })

    host = startHost()
    running.terminals = [{ id: 'pty-1', worktreeId: trial.workspaceId }]
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
      code: 'active_sessions'
    })
    running.terminals = []
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toEqual({
      status: 'discarded',
      branchKept: null
    })
    expect(existsSync(trial.path)).toBe(false)
    await expect(branches()).resolves.toBe('main')
  })

  it('waits for the delete that a restart finishes, instead of judging half a worktree', async () => {
    const trial = await makeTrial()
    const input = await discardInput(trial.workspaceId)
    vi.spyOn(host.runtime, 'removeManagedWorktree').mockReturnValue(new Promise(() => {}))
    void host.owner.discardWorktree(PLUGIN, input)
    await vi.waitFor(async () =>
      expect(
        await readFile(join(testState.dir, 'plugin-worktree-discards.json'), 'utf8')
      ).toContain('removing')
    )
    await rm(join(trial.path, 'app.txt'))
    await writeWorktreeRemovalRecords(testState.dir, () => [
      {
        worktreeId: trial.workspaceId,
        repoId: 'repo-1',
        repoPath: repoDir,
        worktreePath: trial.path,
        branch: 'trial-1',
        head: input.expectedHeadOid,
        deleteBranch: true,
        force: true,
        requestedAt: 1
      }
    ])

    host = startHost()
    await loadWorktreeRemovalRecords(testState.dir)
    const repeat = host.owner.discardWorktree(PLUGIN, input)
    host.runtime.finishInterruptedWorktreeRemovals()
    await expect(repeat).resolves.toEqual({ status: 'discarded', branchKept: null })
    expect(existsSync(trial.path)).toBe(false)
  })

  it('leaves a worktree made at the same path after a crash alone', async () => {
    const trial = await makeTrial()
    const input = await discardInput(trial.workspaceId)
    const removal = vi.spyOn(host.runtime, 'removeManagedWorktree')
    removal.mockRejectedValueOnce(new Error('stopped'))
    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
      code: 'removal_failed'
    })
    expect(existsSync(trial.path)).toBe(true)

    removal.mockImplementationOnce(() => new Promise(() => {}))
    void host.owner.discardWorktree(PLUGIN, input)
    await vi.waitFor(() => expect(removal).toHaveBeenCalledTimes(2))
    host = startHost()
    await host.runtime.removeManagedWorktree(`id:${trial.workspaceId}`, {
      force: true,
      waitForBackgroundRemoval: true
    })
    await host.runtime.createManagedWorktree({
      repoSelector: 'id:repo-1',
      name: 'trial-1',
      branchNameOverride: 'trial-1',
      baseBranch: 'main'
    })

    await expect(host.owner.discardWorktree(PLUGIN, input)).resolves.toMatchObject({
      status: 'discarded',
      branchKept: 'trial-1'
    })
    expect(existsSync(trial.path)).toBe(true)
  })
})
