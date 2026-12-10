import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { Store } from './persistence'
import type { RuntimeWorktreePsSummary } from '../shared/runtime-worktree-contracts'
import type { WorkspaceCleanupBlocker } from '../shared/workspace-cleanup'
import type { WorkspaceCleanupRules } from '../shared/workspace-cleanup-policy'

const dirty = vi.hoisted(() => new Set<string>())

vi.mock('./ipc/workspace-cleanup-scan', () => ({
  scanWorkspaceCleanup: async (_store: unknown, args: { worktreeIds: string[] }) => ({
    candidates: args.worktreeIds.map((worktreeId) => ({
      worktreeId,
      executionHostId: 'local',
      reasons: ['merged'],
      blockers: (dirty.has(worktreeId) ? ['dirty-files'] : []) satisfies WorkspaceCleanupBlocker[],
      lastActivityAt: 0,
      git: { clean: !dirty.has(worktreeId), upstreamAhead: 0, upstreamBehind: 0, checkedAt: 1 }
    }))
  })
}))

import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import { collectWorkspaceCleanupWorkspaces } from './workspace-cleanup-run-evidence'
import { removeWorkspacesForCleanup } from './workspace-cleanup-removal-step'

const RULES: WorkspaceCleanupRules = {
  merged: { enabled: true },
  unchanged: { enabled: false, afterDays: 1 },
  inactive: { enabled: false, afterDays: 30, action: 'delete' },
  automationRuns: { enabled: false },
  orchestrationWorkers: { enabled: false },
  keepWhen: 'any-local-files'
}

function row(
  worktreeId: string,
  lineage: { parent?: string; hostId?: string } = {}
): RuntimeWorktreePsSummary {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: cleanup reads only these listing fields.
  return {
    workspaceKind: 'git',
    worktreeId,
    repoId: worktreeId.split('::')[0],
    ...(lineage.hostId ? { hostId: lineage.hostId } : {}),
    path: worktreeId.split('::')[1],
    branch: 'refs/heads/feature',
    displayName: worktreeId,
    isArchived: false,
    isMainWorktree: false,
    isPinned: false,
    isActive: false,
    unverifiableTerminalCount: 0,
    agents: [],
    parentWorktreeId: lineage.parent ?? null
  } as unknown as RuntimeWorktreePsSummary
}

function folderEdge(worktreeId: string, folder: string) {
  return [
    `worktree:${worktreeId}`,
    { childWorkspaceKey: `worktree:${worktreeId}`, parentWorkspaceKey: `folder:${folder}` }
  ] as const
}

function makeHost(
  rows: RuntimeWorktreePsSummary[],
  recorded: {
    lineage?: Record<string, unknown>
    parents?: Record<string, unknown>
  } = {}
): {
  runtime: QuirkyRuntimeService
  store: Store
} {
  const repos = [...new Set(rows.map((summary) => summary.repoId))].map((id) => ({
    id,
    path: `/${id}`,
    displayName: id,
    badgeColor: '',
    addedAt: 0
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the evidence read uses only these store members.
  const store = {
    getRepos: () => repos,
    getSettings: () => ({ workspaceCleanupPolicy: RULES }),
    getWorkspaceSession: () => undefined,
    getWorktreeMeta: () => undefined,
    getAllWorkspaceLineage: () => recorded.lineage ?? {},
    getAllWorktreeLineage: () => recorded.parents ?? {}
  } as unknown as Store
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the evidence read uses only these runtime members.
  const runtime = {
    getWorktreePs: async () => ({
      worktrees: rows,
      totalCount: rows.length,
      truncated: false
    }),
    getExistingOrchestrationDb: () => null,
    listTerminals: async () => ({ terminals: [], totalCount: 0, truncated: false }),
    getLocalProvider: () => ({ listProcesses: async () => [] }),
    removeManagedWorktree: vi.fn()
  } as unknown as QuirkyRuntimeService
  return { runtime, store }
}

function makeRunner(
  rows: RuntimeWorktreePsSummary[],
  recorded?: Parameters<typeof makeHost>[1]
): WorkspaceCleanupRunner {
  return new WorkspaceCleanupRunner({
    ...makeHost(rows, recorded),
    historyDirectory: '/nonexistent'
  })
}

async function verdicts(runner: WorkspaceCleanupRunner): Promise<Record<string, unknown>> {
  const preview = await runner.preview(RULES)
  return Object.fromEntries(preview.rows.map((r) => [r.worktreeId, r.evaluation]))
}

describe('folder workspace cleanup group', () => {
  beforeEach(() => dirty.clear())

  it.each(['quirky.yaml', 'orca.yaml'])(
    'keeps a checkout whose %s declares an archive hook',
    async (config) => {
      const directory = mkdtempSync(join(tmpdir(), 'quirky-cleanup-archive-'))
      try {
        writeFileSync(join(directory, config), 'scripts:\n  archive: ./archive.sh\n')
        const scripted = `repo-a::${directory}`
        const plain = `repo-a::${join(directory, 'no-config')}`
        const runner = makeRunner([row(scripted), row(plain)])
        expect(await verdicts(runner)).toEqual({
          [scripted]: { action: 'keep', cause: 'archive-script', reason: 'merged' },
          [plain]: { action: 'delete', reason: 'merged' }
        })
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    }
  )

  it('keeps every worktree of a folder workspace while one of them is still in use', async () => {
    dirty.add('repo-c::/c1')
    const runner = makeRunner(
      [
        row('repo-a::/a1'),
        row('repo-b::/b1'),
        row('repo-c::/c1', { parent: 'repo-b::/b1' }),
        row('repo-a::/g1'),
        row('repo-b::/g2'),
        row('repo-a::/solo')
      ],
      {
        lineage: Object.fromEntries([
          folderEdge('repo-a::/a1', 'F'),
          folderEdge('repo-b::/b1', 'F'),
          folderEdge('repo-a::/g1', 'G'),
          folderEdge('repo-b::/g2', 'G')
        ])
      }
    )
    expect(await verdicts(runner)).toEqual({
      'repo-a::/a1': { action: 'keep', cause: 'folder-workspace-sibling', reason: 'merged' },
      'repo-b::/b1': { action: 'keep', cause: 'folder-workspace-sibling', reason: 'merged' },
      'repo-c::/c1': { action: 'keep', cause: 'uncommitted-changes', reason: 'merged' },
      'repo-a::/g1': { action: 'delete', reason: 'merged' },
      'repo-b::/g2': { action: 'delete', reason: 'merged' },
      'repo-a::/solo': { action: 'delete', reason: 'merged' }
    })
  })

  it('keeps the group while a sibling cannot be judged on this host', async () => {
    const runner = makeRunner(
      [
        row('repo-a::/a1'),
        row('repo-b::/b1'),
        row('repo-b::/b1', { hostId: 'ssh:remote' }),
        row('repo-a::/h1')
      ],
      {
        lineage: Object.fromEntries([
          folderEdge('repo-a::/a1', 'F'),
          folderEdge('repo-b::/b1', 'F'),
          folderEdge('repo-a::/h1', 'H')
        ]),
        parents: { 'repo-c::/h2': { parentWorktreeId: 'repo-a::/h1' } }
      }
    )
    expect(await verdicts(runner)).toEqual({
      'repo-a::/a1': { action: 'keep', cause: 'folder-workspace-sibling', reason: 'merged' },
      'repo-b::/b1': { action: 'keep', cause: 'folder-workspace-sibling', reason: 'merged' },
      'repo-a::/h1': { action: 'keep', cause: 'folder-workspace-sibling', reason: 'merged' }
    })
  })

  it('re-checks the folder as listed at removal time, not as the scan saw it', async () => {
    const rows = [row('repo-a::/a1'), row('repo-b::/b1')]
    const lineage: Record<string, unknown> = Object.fromEntries([
      folderEdge('repo-a::/a1', 'F'),
      folderEdge('repo-b::/b1', 'F')
    ])
    const host = makeHost(rows, { lineage })
    const scanned = await collectWorkspaceCleanupWorkspaces({ ...host, globalRules: RULES, now: 1 })
    rows.push(row('repo-c::/n1'))
    const [nKey, nEdge] = folderEdge('repo-c::/n1', 'F')
    lineage[nKey] = nEdge
    dirty.add('repo-c::/n1')

    const target = scanned.find((workspace) => workspace.ref.worktreeId === 'repo-a::/a1')!
    const [result] = await removeWorkspacesForCleanup({
      ...host,
      globalRules: () => RULES,
      removals: [{ workspace: target, ref: target.ref, reason: 'merged' }],
      now: () => Date.UTC(2026, 10, 19)
    })

    expect(result.outcome).toEqual({
      outcome: 'kept',
      keepCause: 'folder-workspace-sibling',
      reason: 'merged',
      keptOnRecheck: true
    })
    expect(host.runtime.removeManagedWorktree).not.toHaveBeenCalled()
  })
})
