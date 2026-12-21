import { describe, expect, it, vi } from 'vitest'
import type {
  LocalModuleActivationAction,
  LocalModuleActivationPlan,
  LocalModuleWindowEntry
} from '../../shared/local-modules/activation-plan'
import type { LocalModuleWindowStatus } from '../../shared/local-modules/control'
import type { ActivationCommit, ActivationExecution } from './activation-executors'
import {
  createGuardedBootExecutor,
  createWindowSafetyCheck,
  type BootFailure
} from './guarded-boot'

function plan(
  action: LocalModuleActivationAction,
  windows: LocalModuleWindowEntry[]
): LocalModuleActivationPlan {
  return {
    version: 1,
    id: 'a'.repeat(64),
    installedBuild: 'b'.repeat(64),
    graphRevision: 1,
    sources: [{ bindingId: 'binding-1', epoch: 0, digests: [] }],
    groups: [
      {
        moduleIds: ['src/renderer/src/main.tsx'],
        action,
        reason: 'test',
        chain: [],
        chains: [],
        owners: [],
        windows,
        services: [],
        stateAtRisk: [],
        missingCapabilities: [],
        alternatives: []
      }
    ],
    action,
    consent: [],
    automatic: false
  }
}

const windows: LocalModuleWindowStatus[] = [
  { id: 1, entry: 'index', activeRevision: 4 },
  { id: 2, entry: 'popout', activeRevision: 4 },
  { id: 3, entry: 'space', activeRevision: 4 }
]

function harness(options: { ackAfterReload?: boolean; current?: () => boolean } = {}) {
  let clock = 0
  let status = windows.map((window) => ({ ...window }))
  const calls: string[] = []
  const failures: BootFailure[] = []
  const deps = {
    windowStatus: () => status,
    checkpoint: vi.fn(async (ids: readonly number[]) => {
      calls.push(`checkpoint:${ids.join(',')}`)
      return () => void calls.push('release')
    }),
    reload: vi.fn(async (ids: readonly number[]) => {
      calls.push(`reload:${ids.join(',')}`)
      if (options.ackAfterReload !== false) {
        status = status.map((window) =>
          ids.includes(window.id) ? { ...window, activeRevision: 5 } : window
        )
      }
    }),
    isWindowOpen: () => true,
    observe: vi.fn((_ids: readonly number[]) => ({
      failures: () => failures,
      dispose: () => void calls.push('dispose')
    })),
    recover: vi.fn((ids: readonly number[]) => void calls.push(`recover:${ids.join(',')}`)),
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms
    }
  }
  const commit = vi.fn<ActivationCommit>(async () => {
    calls.push('commit')
    return { ok: true, revision: 5 }
  })
  const run = (reloadPlan: LocalModuleActivationPlan) => {
    const execution: ActivationExecution = {
      plan: reloadPlan,
      groups: reloadPlan.groups,
      builds: new Map(),
      isCurrent: options.current ?? (() => true),
      commit
    }
    return createGuardedBootExecutor(deps)(execution)
  }
  return {
    deps,
    commit,
    calls,
    run,
    failures
  }
}

describe('guarded boot executor', () => {
  it('commits boot entries and reloads only the affected entries', async () => {
    const { calls, commit, run } = harness()
    const outcome = await run(plan('reload-windows', ['index', 'popout']))
    expect(outcome).toEqual({ ok: true, revision: 5 })
    expect(commit).toHaveBeenCalledWith({ bootEntries: ['index', 'popout'] })
    expect(calls).toEqual(['checkpoint:1,2', 'commit', 'reload:1,2', 'dispose', 'release'])
  })

  it('stops before commit when a window cannot checkpoint', async () => {
    const { deps, commit, run } = harness()
    deps.checkpoint.mockRejectedValueOnce(new Error('Window 1: unsaved editor changes'))
    const outcome = await run(plan('reload-windows', ['index']))
    expect(outcome).toEqual({ ok: false, reason: 'Window 1: unsaved editor changes' })
    expect(commit).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('aborts before commit and releases the checkpoint when the plan went stale', async () => {
    let current = true
    const { calls, commit, run } = harness({ current: () => current })
    const stale = run(plan('reload-windows', ['index']))
    current = false
    const outcome = await stale
    expect(outcome.ok).toBe(false)
    expect(commit).not.toHaveBeenCalled()
    expect(calls).toContain('release')
  })

  it('loads the installed renderer once in unacknowledged windows when nothing can be restored', async () => {
    const { deps, calls, run } = harness({ ackAfterReload: false })
    const outcome = await run(plan('reload-windows', ['index', 'space']))
    expect(outcome).toMatchObject({
      ok: false,
      reason: expect.stringContaining('did not start on the new code in time')
    })
    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(calls.filter((call) => call.startsWith('recover'))).toEqual(['recover:1,3'])
  })

  it('recovers a window that vetoed its reload without reloading it again', async () => {
    const { deps, run } = harness()
    deps.reload.mockRejectedValueOnce(new Error('A window could not unload safely.'))
    const outcome = await run(plan('reload-windows', ['index']))
    expect(outcome).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^A window could not/)
    })
    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(deps.recover).toHaveBeenCalledWith([1])
  })

  it('reports the first boot error and restarts the windows once on the restored candidate', async () => {
    const { deps, commit, calls, run, failures } = harness({ ackAfterReload: false })
    const restore = vi.fn(async (_reason: string) => {
      calls.push('restore')
      return 6
    })
    commit.mockImplementationOnce(async () => {
      calls.push('commit')
      return { ok: true, revision: 5, restore }
    })
    deps.reload.mockImplementationOnce(async (ids: readonly number[]) => {
      calls.push(`reload:${ids.join(',')}`)
      // an older revision's failure is not this attempt's
      failures.push({ windowId: 1, revision: 4, error: 'stale' })
      failures.push({ windowId: 1, revision: 5, error: 'boot threw: broken store' })
      failures.push({ windowId: 2, revision: 5, error: 'second error' })
    })
    deps.reload.mockImplementationOnce(async (ids: readonly number[]) => {
      calls.push(`reload:${ids.join(',')}`)
      acknowledgeAll(deps, ids, 6)
    })
    const outcome = await run(plan('reload-windows', ['index', 'popout']))
    expect(outcome).toEqual({
      ok: false,
      reason: 'boot threw: broken store The previous version was restored.'
    })
    expect(restore).toHaveBeenCalledWith('boot threw: broken store')
    expect(calls).toEqual([
      'checkpoint:1,2',
      'commit',
      'reload:1,2',
      'restore',
      'reload:1,2',
      'dispose',
      'release'
    ])
    expect(deps.recover).not.toHaveBeenCalled()
  })

  it('loads the installed renderer when the restored version also fails to start', async () => {
    const { deps, commit, run, failures } = harness({ ackAfterReload: false })
    commit.mockResolvedValueOnce({ ok: true, revision: 5, restore: async () => 6 })
    deps.reload.mockImplementation(async () => {
      failures.push({ windowId: 1, revision: failures.length ? 6 : 5, error: 'still broken' })
    })
    const outcome = await run(plan('reload-windows', ['index']))
    expect(outcome).toMatchObject({
      ok: false,
      reason: expect.stringContaining('restored as the installed renderer')
    })
    expect(deps.reload).toHaveBeenCalledTimes(2)
    expect(deps.recover).toHaveBeenCalledTimes(1)
    expect(deps.recover).toHaveBeenCalledWith([1])
  })

  it('fails when the windows confirmed a newer revision that withdrew the candidate', async () => {
    const { deps, commit, run } = harness()
    // a window quarantined the candidate and a compensating revision replaced it before the reload
    commit.mockResolvedValueOnce({ ok: true, revision: 4, live: () => false })
    const outcome = await run(plan('reload-windows', ['index']))
    expect(outcome).toEqual({
      ok: false,
      reason: 'A window rejected the new code, so the previous version was restored.'
    })
    expect(deps.recover).not.toHaveBeenCalled()
  })

  it('returns the commit refusal without reloading or recovering', async () => {
    const { deps, commit, run } = harness()
    commit.mockResolvedValueOnce({ ok: false, reason: 'stale' })
    expect(await run(plan('reload-windows', ['index']))).toEqual({ ok: false, reason: 'stale' })
    expect(deps.reload).not.toHaveBeenCalled()
    expect(deps.recover).not.toHaveBeenCalled()
  })
})

function acknowledgeAll(
  deps: { windowStatus: () => LocalModuleWindowStatus[] },
  ids: readonly number[],
  revision: number
): void {
  for (const window of deps.windowStatus()) {
    if (ids.includes(window.id)) {
      window.activeRevision = revision
    }
  }
}

describe('window safety check', () => {
  function check() {
    const inspect = vi.fn(async (_ids: readonly number[], _scope?: 'drafts') => ['draft'])
    return { inspect, safety: createWindowSafetyCheck({ windowStatus: () => windows, inspect }) }
  }

  it('uses the full checklist for reload-windows on the plan entries', async () => {
    const { inspect, safety } = check()
    expect(await safety(plan('reload-windows', ['popout']))).toEqual(['draft'])
    expect(inspect).toHaveBeenCalledWith([2], undefined)
  })

  it('uses the lighter draft check for remount', async () => {
    const { inspect, safety } = check()
    await safety(plan('remount', ['index', 'space']))
    expect(inspect).toHaveBeenCalledWith([1, 3], 'drafts')
  })

  it('does not ask windows about routes that keep them', async () => {
    const { inspect, safety } = check()
    expect(await safety(plan('refresh', ['index']))).toEqual([])
    expect(inspect).not.toHaveBeenCalled()
  })
})
