// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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

  it('reads the history only once opened, and never prices unmeasured work', async () => {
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
    expect(readBudget).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Spending history' }))
    expect(await screen.findByText('Not measured')).toBeInTheDocument()
    expect(screen.getByText('At least $0.70')).toBeInTheDocument()
    expect(screen.getByText('1 older entry not shown')).toBeInTheDocument()
  })
})
