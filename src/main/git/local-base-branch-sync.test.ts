import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runLocalBaseBranchSync } from './local-base-branch-sync'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function divergence() {
  const cwd = mkdtempSync(join(tmpdir(), 'quirky-base-sync-'))
  roots.push(cwd)
  const env = { ...process.env }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  delete env.GIT_INDEX_FILE
  delete env.GIT_COMMON_DIR
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  git('init', '-q')
  git('checkout', '-qb', 'integration')
  git('config', 'user.name', 'Quirky Test')
  git('config', 'user.email', 'quirky@example.test')
  git('config', 'commit.gpgSign', 'false')
  git('config', 'core.hooksPath', '.git/no-hooks')
  git('commit', '--allow-empty', '-qm', 'remote')
  const remoteOid = git('rev-parse', 'HEAD')
  const remoteTrackingRef = 'refs/remotes/origin/integration'
  git('update-ref', remoteTrackingRef, remoteOid)
  git('commit', '--allow-empty', '-qm', 'local')
  const localOid = git('rev-parse', 'HEAD')
  return {
    cwd,
    git,
    snapshot: { localBranch: 'integration', localOid, remoteOid, remoteTrackingRef }
  }
}

it('leaves a checked-out base and its backup namespace untouched', async () => {
  const { cwd, git, snapshot } = divergence()
  await expect(
    runLocalBaseBranchSync(cwd, 'caller', { kind: 'sync', operationId: randomUUID(), snapshot }, {})
  ).resolves.toEqual({ status: 'failed', reason: 'checked_out' })
  expect(git('rev-parse', 'integration')).toBe(snapshot.localOid)
  expect(git('for-each-ref', '--format=%(refname)', 'refs/heads/integration-backup')).toBe('')
})

it('moves the unoccupied base atomically and only its caller can undo', async () => {
  const { cwd, git, snapshot } = divergence()
  git('checkout', '-qb', 'work', snapshot.remoteOid)
  const operationId = randomUUID()
  await expect(
    runLocalBaseBranchSync(cwd, 'caller', { kind: 'sync', operationId, snapshot }, {})
  ).resolves.toEqual({ status: 'synced', backupBranch: 'integration-backup' })
  expect(git('rev-parse', 'integration')).toBe(snapshot.remoteOid)
  expect(git('rev-parse', 'integration-backup')).toBe(snapshot.localOid)
  await expect(
    runLocalBaseBranchSync(cwd, 'other', { kind: 'undo', operationId }, {})
  ).resolves.toEqual({ status: 'failed', reason: 'unknown' })
  await expect(
    runLocalBaseBranchSync(cwd, 'caller', { kind: 'undo', operationId }, {})
  ).resolves.toEqual({ status: 'restored', backupBranch: 'integration-backup' })
  expect(git('rev-parse', 'integration')).toBe(snapshot.localOid)
  expect(git('rev-parse', 'integration-backup')).toBe(snapshot.localOid)
})
