import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import { hasGitCheckpointRef } from './git-checkpoint-restore'
import {
  applyRewindCheckpointStorage,
  readRewindCheckpointStorage
} from './rewind-checkpoint-sqlite'
import {
  RewindCheckpointService,
  checkpointScopeRefPrefix,
  turnCheckpointRef
} from './rewind-checkpoint-service'
import type { RewindCheckpointStorage } from './rewind-checkpoint-schema'
import { rewindCheckpointStorage } from './rewind-checkpoint-storage'
import { captureIndexStoreRoot } from './git-checkpoint-capture-index'
import { resolveLocalGitIndexPath } from './git-checkpoint-repo-probe'
const execFileAsync = promisify(execFile)

const cleanupDirs: string[] = []
const cleanupDbs: JournalHostDatabase[] = []

afterEach(async () => {
  for (const db of cleanupDbs.splice(0)) {
    db.close()
  }
  await Promise.all(
    cleanupDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {}))
  )
})

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
  return stdout.trim()
}

async function createRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'quirky-rewind-test-'))
  cleanupDirs.push(dir)
  await git(dir, ['init', '-b', 'main'])
  await writeFile(path.join(dir, 'tracked.txt'), 'v1\n', 'utf8')
  await writeFile(path.join(dir, 'keep.txt'), 'keep\n', 'utf8')
  await git(dir, ['add', '.'])
  await git(dir, ['commit', '-m', 'initial'])
  return dir
}

async function createSqliteStorage(providerItemIds: Record<string, string> = {}): Promise<{
  db: JournalHostDatabase['db']
  storage: RewindCheckpointStorage
}> {
  const dir = await mkdtemp(path.join(tmpdir(), 'quirky-rewind-journal-'))
  cleanupDirs.push(dir)
  const database = JournalHostDatabase.open(dir)
  cleanupDbs.push(database)
  return {
    db: database.db,
    storage: rewindCheckpointStorage(
      database,
      (_sessionId, itemId) => providerItemIds[itemId] ?? null
    )
  }
}

const silentLogger = {
  info: () => {},
  warn: () => {},
  error: () => {}
}

const notBusy = async () => false

async function fileExists(target: string): Promise<boolean> {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function createUndoFixture() {
  const repo = await createRepo()
  const { storage } = await createSqliteStorage()
  const service = new RewindCheckpointService(storage, silentLogger, () => 42)
  const undo = { sessionId: 'sess-undo', isWorkspaceBusy: notBusy }
  const rewind = { ...undo, itemId: 'quirky:send:u1' }
  await service.captureTurnBaseline({ ...rewind, cwd: repo })
  return { repo, storage, tracked: path.join(repo, 'tracked.txt'), service, rewind, undo }
}

describe('RewindCheckpointService', () => {
  it('captures and restores tracked edits, deletions and untracked files, and keeps gitignore-hidden files, without mutating HEAD or user index', async () => {
    const repo = await createRepo()
    const headBefore = await git(repo, ['rev-parse', 'HEAD'])
    const { storage } = await createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    // Turn 1: clean HEAD fast path
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'quirky:send:m1',
      cwd: repo
    })
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(headBefore)

    // Simulate agent work in turn 1: edit tracked, delete tracked, add untracked + gitignore hiding a file
    await writeFile(path.join(repo, 'tracked.txt'), 'v2-agent\n', 'utf8')
    await rm(path.join(repo, 'keep.txt'))
    await writeFile(path.join(repo, 'notes.txt'), 'untracked\n', 'utf8')
    await writeFile(path.join(repo, '.gitignore'), 'hidden.tmp\n', 'utf8')
    await writeFile(path.join(repo, 'hidden.tmp'), 'secret-after-gitignore\n', 'utf8')

    // User stages an edit before turn 2; capture must not alter user's staged index
    await git(repo, ['add', 'tracked.txt'])
    const stagedBefore = await git(repo, ['diff', '--cached', '--name-only'])

    // Turn 2: dirty capture using kept scratch index
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'quirky:send:m2',
      cwd: repo
    })
    expect(await git(repo, ['diff', '--cached', '--name-only'])).toBe(stagedBefore)

    // Turn 3: unchanged disk should copy turn 2's checkpoint ref
    await service.captureTurnBaseline({
      sessionId: 'sess-1',
      itemId: 'quirky:send:m3',
      cwd: repo
    })
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-1', 'quirky:send:m3'))
    ).toBe(true)

    // Further edits during turn 3
    await writeFile(path.join(repo, 'tracked.txt'), 'v3-agent\n', 'utf8')
    await writeFile(path.join(repo, 'extra.txt'), 'extra\n', 'utf8')

    // Restore back to turn 1
    const restored = await service.restoreForRewind({
      sessionId: 'sess-1',
      itemId: 'quirky:send:m1',
      operationId: 'op-1',
      isWorkspaceBusy: notBusy
    })
    expect(restored.ok).toBe(true)
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v1\n')
    expect(await readFile(path.join(repo, 'keep.txt'), 'utf8')).toBe('keep\n')
    expect(await fileExists(path.join(repo, 'notes.txt'))).toBe(false)
    expect(await fileExists(path.join(repo, '.gitignore'))).toBe(false)
    expect(await readFile(path.join(repo, 'hidden.tmp'), 'utf8')).toBe('secret-after-gitignore\n')
    expect(await fileExists(path.join(repo, 'extra.txt'))).toBe(false)
    expect(await git(repo, ['rev-parse', 'HEAD'])).toBe(headBefore)
    expect(await git(repo, ['branch', '--show-current'])).toBe('main')
  })

  it('preserves user staged index and LF/CRLF line endings under core.autocrlf=true, and cleans refs after worktree deletion', async () => {
    const repo = await createRepo()
    await git(repo, ['config', 'core.autocrlf', 'true'])
    const worktree = path.join(path.dirname(repo), `${path.basename(repo)}-wt`)
    cleanupDirs.push(worktree)
    await git(repo, ['worktree', 'add', '-b', 'feat', worktree])

    const wtIndex = await resolveLocalGitIndexPath(worktree)
    expect(wtIndex).toBeTruthy()
    expect(await fileExists(wtIndex!)).toBe(true)

    const { storage } = await createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    // Stage v-staged in user index, then write v-worktree (LF) on disk before turn 1
    await writeFile(path.join(worktree, 'tracked.txt'), 'staged-v1\n', 'utf8')
    await git(worktree, ['add', 'tracked.txt'])
    await writeFile(path.join(worktree, 'tracked.txt'), 'worktree-lf\nline2\n', 'utf8')

    await service.captureTurnBaseline({
      sessionId: 'sess-wt',
      itemId: 'quirky:send:w1',
      cwd: worktree
    })

    // Agent edits file during turn 1 and replaces a tracked file with a directory
    await writeFile(path.join(worktree, 'tracked.txt'), 'agent-crlf\r\nchanged\r\n', 'utf8')
    await rm(path.join(worktree, 'keep.txt'))
    await mkdir(path.join(worktree, 'keep.txt'), { recursive: true })
    await writeFile(path.join(worktree, 'keep.txt', 'nested.txt'), 'dir-child\n', 'utf8')

    // Rewind files -> working tree restores LF baseline + file-over-dir byte-for-byte AND user's staged index stays intact
    const restored = await service.restoreForRewind({
      sessionId: 'sess-wt',
      itemId: 'quirky:send:w1',
      operationId: 'op-wt',
      isWorkspaceBusy: notBusy
    })
    expect(restored.ok).toBe(true)
    expect(await readFile(path.join(worktree, 'tracked.txt'), 'utf8')).toBe('worktree-lf\nline2\n')
    expect(await readFile(path.join(worktree, 'keep.txt'), 'utf8')).toBe('keep\r\n')
    expect(await git(worktree, ['show', ':tracked.txt'])).toBe('staged-v1')

    // Delete the worktree directory completely, then verify session cleanup still removes the shared-repo ref
    await rm(worktree, { recursive: true, force: true })
    await service.deleteSessionCheckpoints('sess-wt')
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-wt', 'quirky:send:w1'))
    ).toBe(false)
  })

  it('reports non-git folders cleanly and refuses restore when another chat is busy in the workspace', async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'quirky-nongit-'))
    cleanupDirs.push(folder)
    const { storage } = await createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)

    await service.captureTurnBaseline({
      sessionId: 'sess-ng',
      itemId: 'quirky:send:m1',
      cwd: folder
    })
    expect(
      await service.checkRewindCheckpoint({
        sessionId: 'sess-ng',
        itemId: 'quirky:send:m1',
        isWorkspaceBusy: notBusy
      })
    ).toEqual({ canRestoreFiles: false, reason: 'non-git' })

    const repo = await createRepo()
    await service.captureTurnBaseline({
      sessionId: 'sess-busy',
      itemId: 'quirky:send:m1',
      cwd: repo
    })
    await writeFile(path.join(repo, 'tracked.txt'), 'active-edit\n', 'utf8')
    const busy = async () => true
    expect(
      await service.checkRewindCheckpoint({
        sessionId: 'sess-busy',
        itemId: 'quirky:send:m1',
        isWorkspaceBusy: busy
      })
    ).toEqual({ canRestoreFiles: false, reason: 'workspace-busy' })
    expect(
      await service.restoreForRewind({
        sessionId: 'sess-busy',
        itemId: 'quirky:send:m1',
        operationId: 'op-busy',
        isWorkspaceBusy: busy
      })
    ).toEqual({ ok: false, reason: 'workspace-busy' })
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('active-edit\n')
  })

  it('undoes a file rewind once, untracked files included, and refuses once HEAD has moved', async () => {
    const repo = await createRepo()
    const { storage } = await createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)
    await service.captureTurnBaseline({
      sessionId: 'sess-undo',
      itemId: 'quirky:send:u1',
      cwd: repo
    })
    // Edits since the turn that are not the agent's: a manual edit and a new untracked file.
    await writeFile(path.join(repo, 'tracked.txt'), 'manual-edit\n', 'utf8')
    await writeFile(path.join(repo, 'manual.txt'), 'mine\n', 'utf8')

    const rewind = { sessionId: 'sess-undo', itemId: 'quirky:send:u1', isWorkspaceBusy: notBusy }
    expect(await service.restoreForRewind({ ...rewind, operationId: 'op-undo' })).toEqual({
      ok: true
    })
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('v1\n')
    expect(await fileExists(path.join(repo, 'manual.txt'))).toBe(false)

    const undo = { sessionId: 'sess-undo', isWorkspaceBusy: notBusy }
    expect(await service.undoRewindFiles(undo)).toEqual({ ok: true })
    expect(await readFile(path.join(repo, 'tracked.txt'), 'utf8')).toBe('manual-edit\n')
    expect(await readFile(path.join(repo, 'manual.txt'), 'utf8')).toBe('mine\n')
    expect(await service.undoRewindFiles(undo)).toEqual({
      ok: false,
      reason: 'checkpoint-unavailable'
    })

    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'agent commit'])
    expect(await service.checkRewindCheckpoint(rewind)).toEqual({
      canRestoreFiles: false,
      reason: 'head-moved'
    })
    expect(await service.restoreForRewind({ ...rewind, operationId: 'op-moved' })).toEqual({
      ok: false,
      reason: 'head-moved'
    })
    expect(await readFile(path.join(repo, 'manual.txt'), 'utf8')).toBe('mine\n')
  })

  it.each([
    { change: 'adds', before: null },
    { change: 'edits', before: '*.log\n' }
  ])(
    'keeps files ignored only by a .gitignore the turn $change across a rewind and its undo',
    async ({ before }) => {
      const repo = await createRepo()
      const gitignore = path.join(repo, '.gitignore')
      if (before !== null) {
        await writeFile(gitignore, before)
        await git(repo, ['add', '.gitignore'])
        await git(repo, ['commit', '-m', 'ignore logs'])
      }
      const { storage } = await createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      const undo = { sessionId: 'sess-ignored', isWorkspaceBusy: notBusy }
      const rewind = { ...undo, itemId: 'quirky:send:i1' }
      await service.captureTurnBaseline({ ...rewind, cwd: repo })

      const after = `${before ?? ''}.env\nnode_modules/\n`
      const ignored = ['.env', 'node_modules/dep/index.js', 'app/.env', 'app/node_modules/dep.js']
      const agentFile = path.join(repo, 'app', 'src', 'main.ts')
      await writeFile(gitignore, after)
      for (const file of [...ignored.map((entry) => path.join(repo, entry)), agentFile]) {
        await mkdir(path.dirname(file), { recursive: true })
        await writeFile(file, `${path.relative(repo, file)}\n`)
      }
      const expectIgnoredFilesKept = async () => {
        for (const entry of ignored) {
          expect(await readFile(path.join(repo, entry), 'utf8')).toBe(`${entry}\n`)
        }
      }

      expect(await service.restoreForRewind({ ...rewind, operationId: 'op' })).toEqual({ ok: true })
      expect(await readFile(gitignore, 'utf8').catch(() => null)).toBe(before)
      expect(await fileExists(agentFile)).toBe(false)
      await expectIgnoredFilesKept()

      expect(await service.undoRewindFiles(undo)).toEqual({ ok: true })
      expect(await readFile(gitignore, 'utf8')).toBe(after)
      expect(await readFile(agentFile, 'utf8')).toBe('app/src/main.ts\n')
      await expectIgnoredFilesKept()
    }
  )

  it.each([
    { layout: 'only ignored files', gitignore: 'tmp/\n', workspace: 'tmp/play', tracked: false },
    { layout: 'a force-added file', gitignore: 'tmp/\n', workspace: 'tmp/play', tracked: true },
    { layout: 'a catch-all ignore', gitignore: '*\n', workspace: 'projects/foo', tracked: true }
  ])(
    'rewinds and undoes in a workspace nested inside an ignored directory with $layout',
    async ({ gitignore, workspace, tracked }) => {
      const repo = await createRepo()
      const cwd = path.join(repo, workspace)
      const trackedFile = path.join(cwd, 'forced.txt')
      const scratchFile = path.join(cwd, 'scratch.txt')
      await mkdir(cwd, { recursive: true })
      await writeFile(path.join(repo, '.gitignore'), gitignore)
      await writeFile(trackedFile, 'v1\n')
      await git(repo, ['add', '-f', '.gitignore', ...(tracked ? [trackedFile] : [])])
      await git(repo, ['commit', '-m', 'ignore the workspace'])
      const { storage } = await createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      const undo = { sessionId: 'sess-nested-ignored', isWorkspaceBusy: notBusy }
      const rewind = { ...undo, itemId: 'quirky:send:n1' }
      await service.captureTurnBaseline({ ...rewind, cwd })

      await writeFile(trackedFile, 'v2\n')
      await writeFile(scratchFile, 'scratch\n')

      expect(await service.restoreForRewind({ ...rewind, operationId: 'op' })).toEqual({ ok: true })
      expect(await readFile(trackedFile, 'utf8')).toBe(tracked ? 'v1\n' : 'v2\n')
      expect(await readFile(scratchFile, 'utf8')).toBe('scratch\n')

      expect(await service.undoRewindFiles(undo)).toEqual({ ok: true })
      expect(await readFile(trackedFile, 'utf8')).toBe('v2\n')
      expect(await readFile(scratchFile, 'utf8')).toBe('scratch\n')
    }
  )

  it.each([
    { change: 'edited a file', name: 'a.txt', committed: false },
    { change: 'edited a file after a commit', name: 'a.txt', committed: true },
    { change: 'added a file', name: 'added.txt', committed: false }
  ])(
    'refuses a rewind that undo could not reverse once an untracked folder became a repository and the user $change',
    async ({ name, committed }) => {
      const repo = await createRepo()
      const tracked = path.join(repo, 'tracked.txt')
      const tool = path.join(repo, 'tool')
      const file = path.join(tool, name)
      await mkdir(tool)
      await writeFile(path.join(tool, 'a.txt'), 'v1\n')
      const { storage } = await createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      const undo = { sessionId: 'sess-new-nested-repo', isWorkspaceBusy: notBusy }
      const rewind = { ...undo, itemId: 'quirky:send:g1' }
      await service.captureTurnBaseline({ ...rewind, cwd: repo })

      await git(tool, ['init', '-b', 'main'])
      if (committed) {
        await git(tool, ['add', '.'])
        await git(tool, ['commit', '-m', 'scaffold'])
      }
      await writeFile(file, 'my edits\n')
      await writeFile(tracked, 'v2\n')

      expect(await service.restoreForRewind({ ...rewind, operationId: 'op' })).toEqual({
        ok: false,
        reason: 'undo-unavailable'
      })
      expect(await readFile(file, 'utf8')).toBe('my edits\n')
      expect(await readFile(tracked, 'utf8')).toBe('v2\n')
    }
  )

  it('rewinds and undoes a folder the workspace repository tracks after it gains its own repository', async () => {
    const repo = await createRepo()
    const tool = path.join(repo, 'tool')
    const edited = path.join(tool, 'a.txt')
    const added = path.join(tool, 'added.txt')
    await mkdir(tool)
    await writeFile(edited, 'v1\n')
    await git(repo, ['add', '.'])
    await git(repo, ['commit', '-m', 'track the folder'])
    const { storage } = await createSqliteStorage()
    const service = new RewindCheckpointService(storage, silentLogger)
    const undo = { sessionId: 'sess-tracked-nested-repo', isWorkspaceBusy: notBusy }
    const rewind = { ...undo, itemId: 'quirky:send:g2' }
    await service.captureTurnBaseline({ ...rewind, cwd: repo })

    await git(tool, ['init', '-b', 'main'])
    await writeFile(edited, 'my edits\n')
    await writeFile(added, 'new\n')

    expect(await service.restoreForRewind({ ...rewind, operationId: 'op' })).toEqual({ ok: true })
    expect(await readFile(edited, 'utf8')).toBe('v1\n')
    expect(await fileExists(added)).toBe(false)
    expect(await service.undoRewindFiles(undo)).toEqual({ ok: true })
    expect(await readFile(edited, 'utf8')).toBe('my edits\n')
    expect(await readFile(added, 'utf8')).toBe('new\n')
  })

  it('uses only the named operation even when a newer snapshot is ready', async () => {
    const { tracked, service, rewind, undo } = await createUndoFixture()
    await writeFile(tracked, 'before first rewind\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'a-first' })).toEqual({
      ok: true
    })
    await writeFile(tracked, 'before second rewind\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'z-second' })).toEqual({
      ok: true
    })

    const commit = vi.fn(async () => {
      expect(await readFile(tracked, 'utf8')).toBe('before first rewind\n')
      expect(service.hasActiveRestore()).toBe(true)
    })
    expect(await service.undoRewindFiles(undo, { operationId: 'unknown', commit })).toEqual({
      ok: false,
      reason: 'checkpoint-unavailable'
    })
    expect(commit).not.toHaveBeenCalled()
    expect(await readFile(tracked, 'utf8')).toBe('v1\n')
    expect(await service.undoRewindFiles(undo, { operationId: 'a-first', commit })).toEqual({
      ok: true
    })
    expect(commit).toHaveBeenCalledTimes(1)
    expect(await service.undoRewindFiles(undo)).toEqual({ ok: true })
    expect(await readFile(tracked, 'utf8')).toBe('before second rewind\n')
  })

  it('persists legacy Undo and commits the same operation without reapplying its files', async () => {
    const { tracked, storage, service, rewind, undo } = await createUndoFixture()
    await writeFile(tracked, 'older snapshot\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'a-older' })).toEqual({
      ok: true
    })
    await writeFile(tracked, 'latest snapshot\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'z-latest' })).toEqual({
      ok: true
    })
    expect(await service.undoRewindFiles(undo)).toEqual({ ok: true })
    expect(await readFile(tracked, 'utf8')).toBe('latest snapshot\n')
    await writeFile(tracked, 'new edit after manual undo\n')

    const restarted = new RewindCheckpointService(storage, silentLogger)
    const unavailable = { ok: false, reason: 'checkpoint-unavailable' }
    expect(await restarted.undoRewindFiles(undo)).toEqual(unavailable)
    const commit = vi.fn(async () => {})
    expect(
      await restarted.undoRewindFiles(undo, {
        operationId: 'z-latest',
        commit: async () => {
          throw new Error('journal commit refused')
        }
      })
    ).toEqual({ ok: false, reason: 'file-restore-failed' })
    expect(await restarted.undoRewindFiles(undo, { operationId: 'z-latest', commit })).toEqual({
      ok: true
    })
    expect(await restarted.undoRewindFiles(undo, { operationId: 'z-latest', commit })).toEqual(
      unavailable
    )
    expect(commit).toHaveBeenCalledTimes(1)
    expect(await restarted.undoRewindFiles(undo)).toEqual(unavailable)
    expect(await readFile(tracked, 'utf8')).toBe('new edit after manual undo\n')
  })

  it('does not commit or consume the snapshot when file restore is unsafe, and allows retry', async () => {
    const { tracked, service, rewind, undo } = await createUndoFixture()
    await writeFile(tracked, 'before rewind\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'op' })).toEqual({ ok: true })
    await rm(tracked)
    await mkdir(tracked)
    await git(tracked, ['init', '-b', 'main'])

    const commit = vi.fn(async () => {})
    expect(await service.undoRewindFiles(undo, { operationId: 'op', commit })).toEqual({
      ok: false,
      reason: 'file-restore-failed'
    })
    expect(commit).not.toHaveBeenCalled()
    expect(await fileExists(path.join(tracked, '.git', 'HEAD'))).toBe(true)
    await rm(tracked, { recursive: true })
    expect(await service.undoRewindFiles(undo, { operationId: 'op', commit })).toEqual({ ok: true })
    expect(commit).toHaveBeenCalledTimes(1)
    expect(await readFile(tracked, 'utf8')).toBe('before rewind\n')
  })

  it('keeps the prior undo available when a later rewind captures files but refuses to restore', async () => {
    const { repo, tracked, service, rewind, undo } = await createUndoFixture()
    await writeFile(tracked, 'before first rewind\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'first' })).toEqual({
      ok: true
    })
    await writeFile(path.join(repo, '.git', 'info', 'exclude'), '*.ignored\n')
    await rm(tracked)
    await mkdir(tracked)
    const ignored = path.join(tracked, 'precious.ignored')
    await writeFile(ignored, 'keep me\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'refused' })).toEqual({
      ok: false,
      reason: 'file-restore-failed'
    })
    expect(await readFile(ignored, 'utf8')).toBe('keep me\n')
    await rm(tracked, { recursive: true })
    expect(await service.undoRewindFiles(undo)).toEqual({ ok: true })
    expect(await readFile(tracked, 'utf8')).toBe('before first rewind\n')
  })

  it.each([
    { layout: 'a new .gitignore', ignoreFile: '.gitignore', laterTurn: false },
    { layout: 'a .gitignore a later turn saw', ignoreFile: '.gitignore', laterTurn: true },
    { layout: 'info/exclude alone', ignoreFile: '.git/info/exclude', laterTurn: false }
  ])(
    'undo brings back edits to a file ignored since the snapshot by $layout',
    async ({ ignoreFile, laterTurn }) => {
      const repo = await createRepo()
      const envFile = path.join(repo, '.env.local')
      await writeFile(envFile, 'template\n')
      const { storage } = await createSqliteStorage()
      const service = new RewindCheckpointService(storage, silentLogger)
      const undo = { sessionId: 'sess-newly-ignored', isWorkspaceBusy: notBusy }
      const rewind = { ...undo, itemId: 'quirky:send:e1' }
      await service.captureTurnBaseline({ ...rewind, cwd: repo })

      await writeFile(path.join(repo, ignoreFile), '.env.local\n')
      await writeFile(envFile, 'real values\n')
      if (laterTurn) {
        await service.captureTurnBaseline({ ...rewind, itemId: 'quirky:send:e2', cwd: repo })
      }

      expect(await service.restoreForRewind({ ...rewind, operationId: 'op' })).toEqual({ ok: true })
      expect(await readFile(envFile, 'utf8')).toBe('template\n')

      expect(await service.undoRewindFiles(undo)).toEqual({ ok: true })
      expect(await readFile(envFile, 'utf8')).toBe('real values\n')
      expect(await readFile(path.join(repo, ignoreFile), 'utf8')).toBe('.env.local\n')
    }
  )

  it('rolls the workspace back on a rejected journal commit and retries the same snapshot', async () => {
    const { repo, tracked, service, rewind, undo } = await createUndoFixture()
    const before = path.join(repo, 'before.txt')
    const after = path.join(repo, 'after.txt')
    await writeFile(tracked, 'before rewind\n')
    await writeFile(before, 'pre-rewind untracked file\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'op' })).toEqual({ ok: true })
    await writeFile(after, 'post-rewind untracked file\n')
    let atCommit: string | undefined
    expect(
      await service.undoRewindFiles(undo, {
        operationId: 'op',
        commit: async () => {
          atCommit = await readFile(tracked, 'utf8')
          throw new Error('journal commit refused')
        }
      })
    ).toEqual({ ok: false, reason: 'file-restore-failed' })
    expect(atCommit).toBe('before rewind\n')
    expect(await readFile(tracked, 'utf8')).toBe('v1\n')
    expect(await fileExists(before)).toBe(false)
    expect(await readFile(after, 'utf8')).toBe('post-rewind untracked file\n')

    expect(
      await service.undoRewindFiles(undo, { operationId: 'op', commit: async () => {} })
    ).toEqual({ ok: true })
    expect(await readFile(tracked, 'utf8')).toBe('before rewind\n')
    expect(await readFile(before, 'utf8')).toBe('pre-rewind untracked file\n')
    expect(await fileExists(after)).toBe(false)
  })

  it('reports incomplete rollback without overwriting a concurrent edit or consuming the snapshot', async () => {
    const { tracked, service, rewind, undo } = await createUndoFixture()
    await writeFile(tracked, 'before rewind\n')
    expect(await service.restoreForRewind({ ...rewind, operationId: 'op' })).toEqual({ ok: true })
    expect(
      await service.undoRewindFiles(undo, {
        operationId: 'op',
        commit: async () => {
          await writeFile(tracked, 'concurrent user edit\n')
          throw new Error('journal commit refused')
        }
      })
    ).toEqual({ ok: false, reason: 'file-restore-failed', rollbackIncomplete: true })
    expect(await readFile(tracked, 'utf8')).toBe('concurrent user edit\n')
    expect(
      await service.undoRewindFiles(undo, { operationId: 'op', commit: async () => {} })
    ).toEqual({ ok: true })
    expect(await readFile(tracked, 'utf8')).toBe('before rewind\n')
  })

  it('resolves provider_item_id aliases, prunes rewound checkpoints, and sweeps all session refs on delete', async () => {
    const repo = await createRepo()
    // the provider item ids each message took, as the chat's journal reports them
    const { db, storage } = await createSqliteStorage({
      'quirky:send:c1': 'provider-msg-1',
      'quirky:send:c2': 'provider-msg-2'
    })
    const service = new RewindCheckpointService(storage, silentLogger)

    await writeFile(path.join(repo, 'tracked.txt'), 'dirty-1\n', 'utf8')
    await service.captureTurnBaseline({
      sessionId: 'sess-alias',
      itemId: 'quirky:send:c1',
      cwd: repo
    })
    await writeFile(path.join(repo, 'tracked.txt'), 'dirty-2\n', 'utf8')
    await service.captureTurnBaseline({
      sessionId: 'sess-alias',
      itemId: 'quirky:send:c2',
      cwd: repo
    })

    // Seed a leftover ref in the same session scope to prove session deletion sweeps the full prefix
    const leftoverPreRef = `${checkpointScopeRefPrefix('sess-alias')}pre-rewind-crashed`
    const head = await git(repo, ['rev-parse', 'HEAD'])
    await git(repo, ['update-ref', leftoverPreRef, head])

    expect(
      await service.checkRewindCheckpoint({
        sessionId: 'sess-alias',
        itemId: 'provider-msg-1',
        isWorkspaceBusy: notBusy
      })
    ).toEqual({ canRestoreFiles: true })

    // Prune c2 via its canonical provider item id
    await service.pruneAfterRewind('sess-alias', ['provider-msg-2'])
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-alias', 'quirky:send:c2'))
    ).toBe(false)
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-alias', 'quirky:send:c1'))
    ).toBe(true)

    // Delete session -> removes remaining refs, leftover pre-rewind ref, SQLite rows, and kept capture index
    const indexRoot = captureIndexStoreRoot(path.join(repo, '.git'))
    expect((await readdir(indexRoot)).length).toBeGreaterThan(0)
    await service.deleteSessionCheckpoints('sess-alias')
    expect(
      await hasGitCheckpointRef({ cwd: repo }, turnCheckpointRef('sess-alias', 'quirky:send:c1'))
    ).toBe(false)
    expect(await hasGitCheckpointRef({ cwd: repo }, leftoverPreRef)).toBe(false)
    expect(
      readRewindCheckpointStorage(db, { kind: 'list-session', sessionId: 'sess-alias' })
    ).toEqual([])
    expect(await readdir(indexRoot)).toEqual([])
    expect(
      applyRewindCheckpointStorage(db, { kind: 'delete-session', sessionId: 'sess-alias' })
    ).toEqual([])
    expect(checkpointScopeRefPrefix('sess-alias')).toContain('refs/quirky/checkpoints/')
  })
})
