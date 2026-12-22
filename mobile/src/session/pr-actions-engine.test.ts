import { describe, expect, it, vi } from 'vitest'
import { PrActionsEngine, type PrActionMutations } from './pr-actions-engine'
import { deferredPromise } from '../test-support/deferred-promise'
import type { GitHubPrMutationOutcome } from './github-pr-mutations'

type Config = ConstructorParameters<typeof PrActionsEngine>[0]

const succeed = async (): Promise<GitHubPrMutationOutcome> => ({ ok: true })

function engineConfig(
  mutations: Partial<PrActionMutations> = {},
  overrides: Partial<Config> = {}
): Config {
  return {
    mutations: {
      mergePR: succeed,
      setPRAutoMerge: succeed,
      updatePRState: succeed,
      requestReviewers: succeed,
      removeReviewers: succeed,
      rerunChecks: succeed,
      ...mutations
    },
    prNumber: 1,
    refetch: () => {},
    onChange: () => {},
    ...overrides
  }
}

describe('PrActionsEngine — scoped busy clear (overlapping actions)', () => {
  it('a late-resolving action does not clear a newer action busy state', async () => {
    const slow = deferredPromise<GitHubPrMutationOutcome>()
    const engine = new PrActionsEngine(engineConfig({ mergePR: () => slow.promise }))

    // Start merge (sets busy = merge) but don't let it resolve yet.
    const mergePromise = engine.merge()
    expect(engine.isBusy({ kind: 'merge' })).toBe(true)

    // While merge is in-flight, run state to completion (sets then clears busy=state).
    await engine.updateState('closed')
    // State began after merge, so it overwrote busy to 'state', then cleared its own.
    expect(engine.isBusy({ kind: 'state' })).toBe(false)

    // Now let the slow merge finish. Its finally must NOT clear a busy it no longer owns.
    slow.resolve({ ok: true })
    await mergePromise
    // busy stays null (state already cleared); the key point is merge didn't clobber.
    expect(engine.busy).toBeNull()
  })

  it('clears its own busy when it is still the owner', async () => {
    const engine = new PrActionsEngine(engineConfig())
    await engine.merge()
    expect(engine.busy).toBeNull()
  })
})

describe('PrActionsEngine — transport-rejection-normalized outcomes settle cleanly', () => {
  it('routes a { ok:false } outcome to error and clears busy', async () => {
    const engine = new PrActionsEngine(
      engineConfig({ mergePR: async () => ({ ok: false, error: 'socket hung up' }) })
    )
    await engine.merge()
    expect(engine.error).toBe('socket hung up')
    expect(engine.busy).toBeNull()
  })

  it('surfaces a refetch throw as error without rejecting the action promise', async () => {
    const refetch = async () => {
      throw new Error('refresh failed')
    }
    const engine = new PrActionsEngine(engineConfig({}, { refetch }))
    await expect(engine.merge()).resolves.toBeUndefined()
    expect(engine.error).toBe('refresh failed')
    expect(engine.busy).toBeNull()
  })

  it('does not notify on no-op setError(null) at action start', async () => {
    const onChange = vi.fn()
    const engine = new PrActionsEngine(engineConfig({}, { onChange }))
    const pending = engine.merge()
    // The one notify is setBusy: clearing an already-null error is silent.
    expect(onChange).toHaveBeenCalledTimes(1)
    await pending
  })
})

describe('PrActionsEngine — PR identity changes', () => {
  function startSlow(
    mutation: 'setPRAutoMerge' | 'requestReviewers',
    overrides: Partial<Config> = {}
  ) {
    const slow = deferredPromise<GitHubPrMutationOutcome>()
    const refetch = vi.fn()
    const config = engineConfig(
      { [mutation]: () => slow.promise },
      { refetch, onChange: vi.fn(), ...overrides }
    )
    return { slow, refetch, config, engine: new PrActionsEngine(config) }
  }

  it('clears optimistic state when the engine points at a different PR', async () => {
    const { slow, refetch, config, engine } = startSlow('setPRAutoMerge')

    const action = engine.setAutoMerge(true)
    expect(engine.resolveAutoMerge(false)).toBe(true)

    engine.updateConfig({ ...config, prNumber: 2 })
    expect(engine.resolveAutoMerge(false)).toBe(false)
    expect(engine.busy).toBeNull()

    slow.resolve({ ok: true })
    await action
    expect(refetch).not.toHaveBeenCalled()
  })

  it('clears reviewer optimism when switching PR identity', async () => {
    const { slow, refetch, config, engine } = startSlow('requestReviewers')

    const action = engine.requestReviewer('alice')
    expect(engine.resolveReviewerRequested('alice', false)).toBe(true)

    engine.updateConfig({ ...config, prNumber: 2 })
    expect(engine.resolveReviewerRequested('alice', false)).toBe(false)

    slow.resolve({ ok: true })
    await action
    expect(refetch).not.toHaveBeenCalled()
  })

  it('clears in-flight state when only the GitHub host changes', async () => {
    const prRepo = { owner: 'acme', repo: 'widgets' }
    const { slow, refetch, config, engine } = startSlow('setPRAutoMerge', { prRepo })

    const action = engine.setAutoMerge(true)
    expect(engine.resolveAutoMerge(false)).toBe(true)
    expect(engine.isBusy({ kind: 'autoMerge' })).toBe(true)

    engine.updateConfig({ ...config, prRepo: { ...prRepo, host: 'github.acme.test' } })
    expect(engine.resolveAutoMerge(false)).toBe(false)
    expect(engine.busy).toBeNull()

    slow.resolve({ ok: true })
    await action
    expect(refetch).not.toHaveBeenCalled()
  })
})
