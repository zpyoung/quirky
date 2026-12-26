// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  LoopBudgetReport,
  LoopBudgetSummary
} from '../../../../shared/fork-loops/loop-budget-report'
import type { LoopCaps } from '../../../../shared/fork-loops/loop-types'
import { LOCAL_LOOP_HOST } from '../loop-host'
import { LoopBudgetPanel } from './LoopBudgetPanel'

const readBudget = vi.fn<(loopId: string) => Promise<LoopBudgetReport>>()
let previousApi: unknown

function summary(overrides: Partial<LoopBudgetSummary> = {}): LoopBudgetSummary {
  return {
    costMicros: {
      spent: 1_200_000,
      held: 500_000,
      limit: 5_000_000,
      remaining: 3_300_000,
      remainingIsUpperBound: false
    },
    activeMs: { spent: 0, held: 0, limit: null, remaining: null, remainingIsUpperBound: false },
    externalWaitMs: 0,
    iterations: { used: 3, limit: 10 },
    resets: { used: 0, limit: null },
    concurrency: { used: 0, limit: 1 },
    quality: 'reported',
    counts: { reported: 3, estimated: 0, partial: 0, unavailable: 0 },
    assumedMicros: 0,
    enforcement: [],
    unmeasured: [],
    ...overrides
  }
}

function renderPanel(budget: LoopBudgetSummary, caps: LoopCaps = {}): ReturnType<typeof vi.fn> {
  const onAccept = vi.fn()
  render(
    <LoopBudgetPanel
      loopId="loop-1"
      loopState="running"
      budget={budget}
      caps={caps}
      host={LOCAL_LOOP_HOST}
      busy={false}
      onAccept={onAccept}
    />
  )
  return onAccept
}

beforeEach(() => {
  previousApi = window.api
  readBudget.mockReset()
  readBudget.mockRejectedValue(new Error('no answer'))
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { loops: { budget: readBudget } }
  })
})

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
})

describe('LoopBudgetPanel', () => {
  it('shows what is left and what is held for running work', () => {
    renderPanel(summary())
    expect(screen.getByText('$3.30 left · $0.50 held for work')).toBeInTheDocument()
  })

  it('turns an incomplete remainder into an upper bound and an unknown one into words', () => {
    const { costMicros } = summary()
    renderPanel(summary({ costMicros: { ...costMicros, held: 0, remainingIsUpperBound: true } }))
    expect(screen.getByText('at most $3.30 left')).toBeInTheDocument()
    cleanup()
    renderPanel(summary({ costMicros: { ...costMicros, held: null, remaining: null } }))
    expect(screen.getByText('unknown amount left')).toBeInTheDocument()
  })

  it('takes unmeasured usage only with the amount its cap needs', () => {
    const operation = { operationId: 'op-3', kind: 'worker', n: 3, attempt: 0 }
    const { costMicros } = summary()
    const onAccept = renderPanel(
      summary({
        costMicros: { ...costMicros, remainingIsUpperBound: true },
        unmeasured: [operation]
      }),
      // the host timed the work, so no minutes are asked for
      { maxCostUsd: 5, maxActiveMinutes: 60 }
    )
    const count = screen.getByRole('button', { name: 'Count it' })
    expect(count).toBeDisabled()

    fireEvent.change(screen.getByLabelText('Cost to count (USD)'), { target: { value: '0.4' } })
    fireEvent.click(count)
    expect(onAccept.mock.calls).toEqual([
      [{ loopId: 'loop-1', operationId: 'op-3', assumedCostUsd: 0.4 }]
    ])
  })

  it('says that started agents count only when the host counts them', async () => {
    const uncounted = /^Counts the loop's own sessions/
    renderPanel(summary())
    expect(await screen.findByText(uncounted)).toBeInTheDocument()
    cleanup()

    const operationId = 'op-n'
    readBudget.mockResolvedValue({
      version: 1,
      summary: summary(),
      operations: [
        {
          operationId,
          kind: 'nested-run',
          state: 'uncertain',
          n: 1,
          attempt: 0,
          costMicros: null,
          quality: 'unavailable',
          activeMs: null,
          heldMicros: null,
          explanation: null,
          at: 1
        }
      ],
      omittedOperations: 0,
      events: [],
      nestedWork: {
        working: 2,
        unverified: 1,
        agents: { [operationId]: { agent: 'claude', startedAs: 'pipeline-stage' } }
      }
    })
    renderPanel(summary({ unmeasured: [{ operationId, kind: 'nested-run', n: 1, attempt: 0 }] }))
    expect(await screen.findByText(/^Also counts agents that this loop's/)).toBeInTheDocument()
    expect(screen.queryByText(uncounted)).toBeNull()
    expect(screen.getByText(/^2 agents this loop started are still working/)).toBeInTheDocument()
    expect(screen.getByText(/^1 agent this loop started may still be running/)).toBeInTheDocument()
    expect(
      screen.getByText('Work in another agent, iteration 1 · Pipeline stage, Claude')
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Spending history' }))
    expect(await screen.findByText('Pipeline stage, Claude')).toBeInTheDocument()
    expect(screen.getByText('Not measured')).toBeInTheDocument()
  })

  it('asks again while a started agent works, because its end may change no cost', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const report = (working: number): LoopBudgetReport => ({
      version: 1,
      summary: summary(),
      operations: [],
      omittedOperations: 0,
      events: [],
      nestedWork: { working, unverified: 0, agents: {} }
    })
    readBudget.mockResolvedValueOnce(report(1)).mockResolvedValue(report(0))
    try {
      renderPanel(summary())
      expect(await screen.findByText(/^1 agent this loop started is still/)).toBeInTheDocument()
      await act(() => vi.advanceTimersByTimeAsync(20_000))
      expect(screen.queryByText(/is still working/)).toBeNull()
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      expect(readBudget).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the history only once opened, and never prices unmeasured work', async () => {
    const operation = {
      state: 'settled' as const,
      attempt: 0,
      activeMs: 1000,
      heldMicros: null,
      explanation: null,
      at: 1
    }
    readBudget.mockResolvedValue({
      version: 1,
      summary: summary(),
      operations: [
        {
          ...operation,
          operationId: 'op-2',
          kind: 'worker',
          n: 2,
          costMicros: null,
          quality: 'unavailable'
        },
        {
          ...operation,
          operationId: 'op-1',
          kind: 'worker',
          n: 1,
          costMicros: 700_000,
          quality: 'partial'
        }
      ],
      omittedOperations: 1,
      events: []
    })
    renderPanel(summary())
    expect(screen.queryByText('At least $0.70')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Spending history' }))
    expect(await screen.findByText('Not measured')).toBeInTheDocument()
    expect(screen.getByText('At least $0.70')).toBeInTheDocument()
    expect(screen.getByText('1 older entry not shown')).toBeInTheDocument()
  })

  it('says once and in words what was refused and why', async () => {
    const refusals = [
      ['refused the next attempt: cap-cost', 'The next attempt · Cost cap reached'],
      [
        'refused the next attempt: cap-time (deadline-passed)',
        'The next attempt · Time cap reached'
      ],
      [
        'refused the next attempt: cap-cost (final-check-reserve)',
        'The next attempt · Cost cap reached · What is left is kept back for the final check.'
      ],
      [
        'refused a race of 3 workers: resets-limit',
        'A race of 3 workers · No fresh starts are left.'
      ],
      [
        'refused a race of 3 workers: iterations-limit',
        'A race of 3 workers · The loop has fewer iterations left than the race has workers.'
      ],
      [
        'refused a race of 3 workers: limit-reached',
        "A race of 3 workers · What is left of the loop's budget doesn't cover every worker and the final check."
      ],
      ['refused another agent: cost-limit', 'Work in another agent · Cost cap reached'],
      ['refused a referee: limit-reached', 'Judging the result · A limit of this loop is reached.'],
      ['refused the next attempt: moon-phase', 'The next attempt · moon phase'],
      ['refused two things at once: moon-phase', 'two things at once: moon-phase']
    ]
    readBudget.mockResolvedValue({
      version: 1,
      summary: summary(),
      operations: [],
      omittedOperations: 0,
      events: refusals.map(([detail = ''], at) => ({ at, kind: 'refused', detail, by: 'host' }))
    })
    renderPanel(summary())
    fireEvent.click(screen.getByRole('button', { name: 'Spending history' }))
    const changes = await screen.findByRole('list', { name: 'Limit changes' })
    expect([...changes.children].map(({ textContent }) => textContent)).toEqual(
      refusals.map(([, text]) => `Refused: ${text} (the host)`)
    )
  })
})
