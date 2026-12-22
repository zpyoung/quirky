import { describe, expect, it, vi } from 'vitest'
import {
  createCoordinatorRig,
  feedHookStatuses,
  HOOK_DONE_QUIET_MS,
  hookStatus,
  useAgentCompletionCoordinatorLifecycle
} from './agent-completion-coordinator-test-harness'
import type {
  AgentCompletionCoordinator,
  AgentCompletionCoordinatorOptions,
  AgentCompletionStatusSnapshot
} from './agent-completion-coordinator-types'

type Extra = Partial<AgentCompletionStatusSnapshot>

const claudeTurn =
  (prompt: string) =>
  (state: 'working' | 'done', stateStartedAt: number, extra: Extra = {}) =>
    hookStatus(state, 'claude', { prompt, stateStartedAt, ...extra })

const review = claudeTurn('review the PR')
const firstTurn = claudeTurn('first turn')
const secondTurn = claudeTurn('second turn')

const STARTED = 1_700_000_000_000
const ENDED = 1_700_000_005_000
const STAMP: Extra = { turnCompletedAt: ENDED }
const reviewStarted = review('working', STARTED)
const gatedStop = review('working', STARTED, STAMP)
const allClear = review('done', 1_700_000_055_000, STAMP)

function createPane(
  dispatchCompletion = vi.fn(),
  overrides: Partial<AgentCompletionCoordinatorOptions> = {}
) {
  return createCoordinatorRig({ dispatchCompletion, ...overrides }).coordinator
}

/** Two coordinators on one pane, each timing the same turn on its own clock. */
function createSiblings(statusLanes = false) {
  const dispatchCompletion = vi.fn()
  const createLocal = () => createPane(dispatchCompletion, statusLanes ? { statusLane: 'pty' } : {})
  const host = createPane(dispatchCompletion, statusLanes ? { statusLane: 'hook' } : {})
  return { dispatchCompletion, createLocal, local: createLocal(), host }
}

function stampFirstTurn(local: AgentCompletionCoordinator, host: AgentCompletionCoordinator): void {
  local.observeHookStatus(firstTurn('working', 5_000))
  feedHookStatuses(
    host,
    firstTurn('working', 2_000),
    firstTurn('working', 2_000, { turnCompletedAt: 2_500 })
  )
}

describe('agent completion coordinator stamped turn boundary', () => {
  useAgentCompletionCoordinatorLifecycle()

  it.each([
    {
      title: 'ignores a turn end time that cannot name a turn',
      statuses: [reviewStarted, review('working', STARTED, { turnCompletedAt: Number.NaN })]
    },
    {
      title: 'does not announce a gated Stop for a turn it never saw start',
      statuses: [gatedStop]
    }
  ])('$title', ({ statuses }) => {
    const { coordinator, dispatchCompletion } = createCoordinatorRig()

    feedHookStatuses(coordinator, ...statuses)

    expect(dispatchCompletion).not.toHaveBeenCalled()
  })

  it('does not announce the all-clear after first seeing a stamped turn tail', () => {
    const dispatchCompletion = vi.fn()
    const first = createPane(dispatchCompletion)

    first.observeHookStatus(gatedStop)
    first.dispose()

    createPane(dispatchCompletion).observeHookStatus(allClear)
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).not.toHaveBeenCalled()
  })

  it('announces a gated Stop immediately and treats the later all-clear as the same turn', () => {
    const { coordinator, dispatchCompletion, dispatchHookLifecycle } = createCoordinatorRig()
    const lastAssistantMessage = 'Which cells need hand-verification?'

    feedHookStatuses(
      coordinator,
      reviewStarted,
      review('working', STARTED, { ...STAMP, lastAssistantMessage })
    )

    expect(dispatchCompletion).toHaveBeenCalledExactlyOnceWith(
      'claude',
      expect.objectContaining({
        source: 'hook',
        quietedHookDone: false,
        agentStatus: expect.objectContaining({
          state: 'done',
          lastAssistantMessage,
          stateStartedAt: ENDED,
          turnCompletedAt: ENDED
        })
      })
    )
    expect(dispatchHookLifecycle).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: 'working', turnCompletedAt: ENDED })
    )

    coordinator.observeHookStatus({ ...allClear, lastAssistantMessage })
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    expect(dispatchHookLifecycle).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: 'done', turnCompletedAt: ENDED })
    )
  })

  it.each(['before', 'after'] as const)(
    'does not let a sibling OSC all-clear arriving %s the host stamp duplicate it',
    (allClearOrder) => {
      const { local, host, dispatchCompletion } = createSiblings()
      const localAllClear = review('done', 5_500)

      local.observeHookStatus(review('working', 5_000))
      host.observeHookStatus(review('working', 2_000))
      if (allClearOrder === 'before') {
        local.observeHookStatus(localAllClear)
      }
      host.observeHookStatus(
        review('working', 2_000, {
          lastAssistantMessage: 'Review complete.',
          turnCompletedAt: 2_500
        })
      )
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      if (allClearOrder === 'after') {
        local.observeHookStatus(localAllClear)
      }
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    }
  )

  it('does not consume a fresh turn as the all-clear for an earlier stamped tail', () => {
    const { local, host, dispatchCompletion } = createSiblings()
    stampFirstTurn(local, host)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    feedHookStatuses(local, secondTurn('working', 6_000), secondTurn('done', 6_500))
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).toHaveBeenCalledTimes(2)
  })

  it('keeps sibling tail suppression after the host stamped all-clear arrives first', () => {
    const { local, host, dispatchCompletion } = createSiblings()
    stampFirstTurn(local, host)
    host.observeHookStatus(firstTurn('done', 3_000, { turnCompletedAt: 2_500 }))
    feedHookStatuses(local, firstTurn('done', 5_500), firstTurn('done', 5_500))
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).toHaveBeenCalledTimes(1)
  })

  it('releases a stamped tail when its host reports a new same-state turn', () => {
    const { local, host, dispatchCompletion } = createSiblings()
    stampFirstTurn(local, host)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    host.observeHookStatus(secondTurn('working', 2_000))
    feedHookStatuses(local, secondTurn('working', 5_000), secondTurn('done', 5_500))
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).toHaveBeenCalledTimes(2)
  })
})

describe('agent completion coordinator stamped turn replay', () => {
  useAgentCompletionCoordinatorLifecycle()

  it.each(['pty-first', 'host-first'] as const)(
    'releases stamped fallback dedupe when the next turn arrives %s',
    (workingOrder) => {
      const { local, host, dispatchCompletion } = createSiblings(true)
      stampFirstTurn(local, host)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      const steps = [
        () => local.observeTitleWorking(),
        () => host.observeHookStatus(secondTurn('working', 2_000))
      ]
      for (const step of workingOrder === 'pty-first' ? steps : steps.toReversed()) {
        step()
      }
      local.observeClassifiedTitleCompletion('Claude done')

      expect(dispatchCompletion).toHaveBeenCalledTimes(2)
    }
  )

  it.each(['before', 'after'] as const)(
    'keeps sibling tail replay suppression when the pane remounts %s its all-clear',
    (remountOrder) => {
      const { local, host, createLocal, dispatchCompletion } = createSiblings(true)
      const localAllClear = firstTurn('done', 5_500)
      stampFirstTurn(local, host)
      expect(dispatchCompletion).toHaveBeenCalledTimes(1)

      if (remountOrder === 'after') {
        local.observeHookStatus(localAllClear)
      }
      local.dispose()
      createLocal().observeHookStatus(localAllClear)
      vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

      expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    }
  )

  it('does not replay a stamped turn or its all-clear after a working title blip', () => {
    const { coordinator, dispatchCompletion, dispatchHookLifecycle } = createCoordinatorRig()

    feedHookStatuses(coordinator, reviewStarted, gatedStop)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2_000)
    coordinator.observeTitleWorking()

    coordinator.observeHookStatus(gatedStop)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    coordinator.observeHookStatus(review('done', 1_700_000_050_000, STAMP))
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    expect(dispatchHookLifecycle).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: 'done', turnCompletedAt: ENDED })
    )
  })

  it.each([
    {
      title: 'does not double-fire after a live remount between the gated Stop and the all-clear',
      workingTitleBlip: false
    },
    {
      title: 'keeps stamped replay suppression through a working title and live remount',
      workingTitleBlip: true
    }
  ])('$title', ({ workingTitleBlip }) => {
    const dispatchCompletion = vi.fn()
    const first = createPane(dispatchCompletion)

    feedHookStatuses(first, reviewStarted, gatedStop)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)
    if (workingTitleBlip) {
      vi.advanceTimersByTime(2_000)
      first.observeTitleWorking()
    }
    first.dispose()

    createPane(dispatchCompletion).observeHookStatus(allClear)
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).toHaveBeenCalledTimes(1)
  })

  it('does not let a pane title duplicate another coordinator stamped completion', () => {
    const dispatchCompletion = vi.fn()
    const hook = createPane(dispatchCompletion)
    const pane = createPane(dispatchCompletion)
    const titleTurn = () => {
      pane.observeTitleWorking()
      pane.observeClassifiedTitleCompletion('Claude done')
    }

    feedHookStatuses(hook, reviewStarted, gatedStop)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2_000)
    titleTurn()

    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    hook.observeHookStatus(allClear)
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    titleTurn()

    expect(dispatchCompletion).toHaveBeenCalledTimes(2)
  })

  it('does not let a vetoed gated Stop swallow the later all-clear', () => {
    const { coordinator, dispatchCompletion } = createCoordinatorRig()

    coordinator.observeHookStatus(reviewStarted)
    coordinator.observeClassifiedTitleCompletion('Claude done')
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    coordinator.observeHookStatus(gatedStop)
    expect(dispatchCompletion).toHaveBeenCalledTimes(1)

    coordinator.observeHookStatus(allClear)
    vi.advanceTimersByTime(HOOK_DONE_QUIET_MS)

    expect(dispatchCompletion).toHaveBeenCalledTimes(1)
  })
})
