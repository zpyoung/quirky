import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Store } from './persistence'
import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { Repo } from '../shared/repo-types'
import type { Worktree } from '../shared/worktree/types'
import { getDefaultWorkspaceCleanupRules } from '../shared/workspace-cleanup-policy'
import { formatWorkspaceCleanupReport } from '../cli/workspace-cleanup-format'
import { mergeWorktree } from './ipc/worktree-metadata-merge'
import {
  createEmptyWorkspaceCleanupGitEvidence,
  readWorkspaceCleanupGitEvidence
} from './ipc/workspace-cleanup-git-evidence'
import { listCleanupGitWorktrees } from './ipc/workspace-cleanup-worktree-listing'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'

vi.mock(import('./ipc/workspace-cleanup-git-evidence'), async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, readWorkspaceCleanupGitEvidence: vi.fn() }
})
vi.mock(import('./ipc/workspace-cleanup-worktree-listing'), async (importOriginal) => {
  const original = await importOriginal()
  return { ...original, listCleanupGitWorktrees: vi.fn(original.listCleanupGitWorktrees) }
})
vi.mock('./workspace-cleanup-removal-sizes', () => ({ measureRemovalSizes: async () => {} }))

const readEvidence = vi.mocked(readWorkspaceCleanupGitEvidence)
const listGit = vi.mocked(listCleanupGitWorktrees)
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-cleanup-runner-'))
  listGit.mockClear()
  readEvidence.mockReset().mockImplementation(async () => ({
    ...createEmptyWorkspaceCleanupGitEvidence(),
    clean: true,
    checkedAt: Date.now()
  }))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function fixture(count: number) {
  const repo: Repo = {
    id: 'repo',
    path: directory,
    displayName: 'scratch',
    badgeColor: '',
    addedAt: 1
  }
  const rules = getDefaultWorkspaceCleanupRules()
  rules.inactive = { enabled: true, afterDays: 1, action: 'delete' }
  const remoteRepo: Repo = { ...repo, executionHostId: 'ssh:other' }
  const rows = Array.from({ length: count }, (_, index): Worktree => {
    const name = String(index).padStart(2, '0')
    return {
      ...mergeWorktree(
        repo.id,
        {
          path: join(directory, `worktree-${name}`),
          branch: `refs/heads/worktree-${name}`,
          head: 'a'.repeat(40),
          isMainWorktree: false,
          isBare: false
        },
        undefined
      ),
      hostId: 'local',
      instanceId: name
    }
  })
  const summaries = rows.map((row) => ({
    worktreeId: row.id,
    worktreeInstanceId: row.instanceId,
    repoId: row.repoId,
    hostId: row.hostId,
    displayName: row.displayName,
    path: row.path,
    branch: row.branch,
    parentWorktreeId: null,
    unverifiableTerminalCount: 0,
    agents: []
  }))
  let exposeRows = true
  const getWorktreePs = vi.fn(
    async (
      _limit: number,
      _sourceDefaults: boolean,
      _agentWait: boolean,
      takeRows?: (rows: Worktree[]) => void
    ) => {
      takeRows?.(exposeRows ? rows : rows.map((row) => ({ ...row, hostId: 'ssh:other' })))
      return { worktrees: summaries, truncated: false, totalCount: count }
    }
  )
  const removeManagedWorktree = vi.fn(async () => ({}))
  // SAFETY: The runner, scanner and terminal probe read only these inert host ports in this fixture.
  const runtime = {
    getWorktreePs,
    onClientEvent: () => () => {},
    getExistingOrchestrationDb: () => null,
    listTerminals: async () => ({ terminals: [], truncated: false }),
    getLocalProvider: () => ({ listProcesses: async () => [] }),
    removeManagedWorktree,
    notifyWorkspaceCleanupRunFinished: () => {}
  } as unknown as QuirkyRuntimeService
  // SAFETY: The runner and scanner read only these store ports; durable progress uses the test directory.
  const store = {
    getRepos: () => [repo, remoteRepo],
    getSettings: () => ({ workspaceCleanupPolicy: rules }),
    getGitHubCache: () => ({ pr: {} }),
    getWorkspaceSession: () => undefined,
    onSettingsChanged: () => () => {}
  } as unknown as Store
  return {
    repo,
    rules,
    rows,
    removeManagedWorktree,
    getWorktreePs,
    hideOwnedRows: () => {
      exposeRows = false
    },
    runner: () => new WorkspaceCleanupRunner({ runtime, store, historyDirectory: directory })
  }
}

it('checks at most 32 + 32 exact catalog rows, then reports and resumes the next page after restart', async () => {
  const host = fixture(35)
  const first = host.runner()
  first.start()
  try {
    const receipt = await first.runNow('cli')
    expect(receipt.error).toBeUndefined()
    expect(receipt.counts.removed).toBe(32)
    expect(readEvidence).toHaveBeenCalledTimes(64)
    expect(host.getWorktreePs).toHaveBeenCalledTimes(33)
    expect(host.removeManagedWorktree).toHaveBeenCalledTimes(32)
    expect(new Set(readEvidence.mock.calls.map(([row]) => row.id))).toEqual(
      new Set(host.rows.slice(0, 32).map((row) => row.id))
    )
  } finally {
    first.stop()
  }

  const restarted = host.runner()
  const report = await restarted.report()
  expect(report.progress).toMatchObject({
    initialChecks: 32,
    rechecks: 32,
    deferred: 3,
    cycleComplete: false
  })
  expect(formatWorkspaceCleanupReport(report)).toContain('32 Git checks, 32 rechecks, 3 deferred')
  readEvidence.mockClear()
  restarted.start()
  try {
    expect((await restarted.runNow('run-now')).rows.map((row) => row.worktreeId)).toEqual(
      host.rows.slice(32).map((row) => row.id)
    )
    expect(readEvidence).toHaveBeenCalledTimes(6)
    expect(listGit).not.toHaveBeenCalled()
    expect((await restarted.report()).progress).toMatchObject({
      initialChecks: 3,
      rechecks: 3,
      deferred: 0,
      cycleComplete: true
    })
    host.repo.addedAt++
    expect((await restarted.report()).progress).toBeUndefined()
    host.repo.addedAt--
    host.rules.inactive.afterDays++
    expect((await restarted.report()).progress).toBeUndefined()
  } finally {
    restarted.stop()
  }
})

it('does not borrow same-ID rows from another owner or relist when the exact catalog row is absent', async () => {
  const host = fixture(1)
  host.hideOwnedRows()
  const runner = host.runner()
  runner.start()
  try {
    const run = await runner.runNow('cli')
    expect(run.rows).toMatchObject([{ outcome: 'kept', keepCause: 'git-unknown' }])
    expect(readEvidence).not.toHaveBeenCalled()
    expect(listGit).not.toHaveBeenCalled()
    expect(host.removeManagedWorktree).not.toHaveBeenCalled()
    expect((await runner.report()).progress).toMatchObject({ initialChecks: 0, rechecks: 0 })
  } finally {
    runner.stop()
  }
})

it('keeps a checkout that switches to registration-only after the original decision', async () => {
  const host = fixture(1)
  readEvidence
    .mockResolvedValueOnce({
      ...createEmptyWorkspaceCleanupGitEvidence(),
      clean: true,
      checkedAt: 1
    })
    .mockResolvedValueOnce({
      ...createEmptyWorkspaceCleanupGitEvidence(),
      clean: true,
      checkedAt: 1,
      prunableRegistration: 'fresh-proof'
    })
  const runner = host.runner()
  runner.start()
  try {
    const run = await runner.runNow('cli')
    expect(run.rows).toMatchObject([
      { outcome: 'kept', keepCause: 'git-unknown', keptOnRecheck: true }
    ])
    expect(host.removeManagedWorktree).not.toHaveBeenCalled()
  } finally {
    runner.stop()
  }
})
