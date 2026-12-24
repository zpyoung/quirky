import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from './persistence'
import type { QuirkyRuntimeService } from './runtime/quirky-runtime'
import type { WorkspaceCleanupCandidate } from '../shared/workspace-cleanup'
import { LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import { verifyWorkspaceCleanupRemovalCandidates } from './workspace-cleanup-removal-evidence'
import { readWorkspaceCleanupTerminalActivity } from './workspace-cleanup-terminal-activity'
import { readWorkspaceCleanupHold } from './workspace-cleanup-holds'

vi.mock('./workspace-cleanup-holds', () => ({ readWorkspaceCleanupHold: vi.fn() }))

vi.mock('./workspace-cleanup-terminal-activity', () => ({
  readWorkspaceCleanupTerminalActivity: vi.fn()
}))

const ID = 'repo::/workspace/finished'
function candidate(): WorkspaceCleanupCandidate {
  return {
    worktreeId: ID,
    repoId: 'repo',
    repoName: 'Runewright',
    displayName: 'Finished',
    branch: 'finished',
    path: '/workspace/finished',
    connectionId: null,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    tier: 'review',
    selectedByDefault: false,
    reasons: ['merged'],
    blockers: [],
    lastActivityAt: 100,
    localContext: {
      terminalTabCount: 0,
      cleanEditorTabCount: 0,
      browserTabCount: 0,
      diffCommentCount: 0,
      newestDiffCommentAt: null,
      retainedDoneAgentCount: 0
    },
    git: {
      clean: true,
      upstreamAhead: 0,
      upstreamBehind: 0,
      checkedAt: 100,
      merge: { headInDefaultBranch: true, aheadOfDefault: 0 },
      atRiskLocalFiles: { count: 0, complete: true, samplePaths: [] }
    },
    fingerprint: 'finished|head-1|clean'
  }
}

function setup(
  options: {
    dirty?: boolean
    active?: boolean
    agent?: string
    folder?: boolean
    truncated?: boolean
  } = {}
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unsaved-buffer evidence only reads the workspace session from this store.
  const store = {
    getWorkspaceSession: () => ({
      openFilesByWorktree: {
        [ID]: options.dirty ? [{ dirtyDraftContent: 'unsaved change' }] : []
      }
    })
  } as unknown as Store
  const summary = {
    worktreeId: ID,
    hostId: LOCAL_EXECUTION_HOST_ID,
    workspaceKind: options.folder ? 'folder-workspace' : 'git',
    isActive: options.active ?? false,
    isPinned: false,
    isMainWorktree: false,
    unverifiableTerminalCount: 0,
    agents: options.agent ? [{ paneKey: 'pane', state: options.agent }] : []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: removal evidence needs only a workspace roster; terminal probing is isolated at its provider boundary.
  const runtime = {
    getWorktreePs: vi.fn(async () => ({
      worktrees: [summary],
      truncated: options.truncated ?? false
    }))
  } as unknown as QuirkyRuntimeService
  return { store, runtime }
}

beforeEach(() => {
  vi.mocked(readWorkspaceCleanupHold).mockReturnValue(null)
  vi.mocked(readWorkspaceCleanupTerminalActivity).mockResolvedValue('idle')
})

describe('owner-host evidence for lossless removal', () => {
  it('marks only complete owner-host checks and preserves Git blockers', async () => {
    const { store, runtime } = setup()
    const row = candidate()
    row.blockers.push('dirty-files')
    const [checked] = await verifyWorkspaceCleanupRemovalCandidates(store, runtime, [row])
    expect(checked).toMatchObject({ removalSafetyChecked: true, blockers: ['dirty-files'] })
  })

  it.each([
    [{ dirty: true }, 'dirty-editor-buffer'],
    [{ active: true }, 'active-workspace'],
    [{ agent: 'working' }, 'live-agent'],
    [{ folder: true }, 'folder-repo']
  ] as const)('protects %j with %s', async (options, blocker) => {
    const { store, runtime } = setup(options)
    const [checked] = await verifyWorkspaceCleanupRemovalCandidates(store, runtime, [candidate()])
    expect(checked?.blockers).toContain(blocker)
  })

  it.each(['running', 'unknown'] as const)('protects %s terminals', async (activity) => {
    vi.mocked(readWorkspaceCleanupTerminalActivity).mockResolvedValue(activity)
    const { store, runtime } = setup()
    const [checked] = await verifyWorkspaceCleanupRemovalCandidates(store, runtime, [candidate()])
    expect(checked?.blockers).toContain(
      activity === 'running' ? 'running-terminal' : 'terminal-liveness-unknown'
    )
  })

  it('requests host activity for exact candidates, including hidden external worktrees', async () => {
    const { store, runtime } = setup()
    await verifyWorkspaceCleanupRemovalCandidates(store, runtime, [candidate()])
    expect(runtime.getWorktreePs).toHaveBeenCalledWith(100_000, true, false, [ID])
  })

  it('lets a requested removal pass a finished agent report held by the avatar', async () => {
    vi.mocked(readWorkspaceCleanupHold).mockImplementation((_id, ignoreFinishedReports) =>
      ignoreFinishedReports ? null : 'avatar-held'
    )
    const { store, runtime } = setup({ agent: 'done' })
    const row = candidate()
    row.blockers = ['avatar-held']
    const [checked] = await verifyWorkspaceCleanupRemovalCandidates(store, runtime, [row])
    expect(checked).toMatchObject({ removalSafetyChecked: true, blockers: [] })
  })

  it.each([
    ['workstream-member', 'idle', 'done'],
    ['avatar-held', 'running', 'done'],
    ['avatar-held', 'unknown', 'done'],
    ['avatar-held', 'idle', 'working']
  ] as const)('keeps %s when activity is %s and the agent is %s', async (hold, activity, agent) => {
    vi.mocked(readWorkspaceCleanupHold).mockReturnValue(hold)
    vi.mocked(readWorkspaceCleanupTerminalActivity).mockResolvedValue(activity)
    const { store, runtime } = setup({ agent })
    const row = candidate()
    row.blockers = [hold]
    const [checked] = await verifyWorkspaceCleanupRemovalCandidates(store, runtime, [row])
    expect(checked?.blockers).toContain(hold)
  })

  it('keeps an unresolved question even when every agent is done', async () => {
    vi.mocked(readWorkspaceCleanupHold).mockReturnValue('avatar-held')
    const { store, runtime } = setup({ agent: 'done' })
    const [checked] = await verifyWorkspaceCleanupRemovalCandidates(store, runtime, [candidate()])
    expect(checked?.blockers).toContain('avatar-held')
  })

  it('never certifies the same checkout id on another host', async () => {
    const { store, runtime } = setup()
    const row = candidate()
    row.executionHostId = 'runtime:other'
    const [checked] = await verifyWorkspaceCleanupRemovalCandidates(store, runtime, [row])
    expect(checked?.removalSafetyChecked).toBeUndefined()
  })

  it('refuses an incomplete workspace roster', async () => {
    const { store, runtime } = setup({ truncated: true })
    await expect(
      verifyWorkspaceCleanupRemovalCandidates(store, runtime, [candidate()])
    ).rejects.toThrow('every workspace')
  })
})
