// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAdaptiveLoop } from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import {
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../../../shared/fork-loops/capability'
import type {
  LoopCheckpointList,
  LoopResultComparison
} from '../../../../shared/fork-loops/loop-checkpoint'
import {
  checkpointView,
  comparedResult,
  comparisonOf,
  tradeoffObjective
} from '../../../../shared/fork-loops/loop-result-comparison.test-fixture'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { LOCAL_LOOP_HOST } from '../loop-host'
import { LoopResults } from './LoopResults'

const HOST = [LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY, LOOPS_TRADEOFFS_RUNTIME_CAPABILITY]
const checkpoints = vi.fn()
const chooseCheckpoint = vi.fn()

const results = [
  comparedResult(1, [90, 30]),
  comparedResult(2, [80, null]),
  comparedResult(3, [75, 40], {
    standing: 'dominated',
    dominatedBy: [{ checkpoint: 1, better: ['metric', 'time'] }],
    reasons: [{ code: 'dominated_by', subject: 'checkpoint:1' }]
  }),
  comparedResult(4, [95, 10], {
    standing: 'infeasible',
    selectable: false,
    reasons: [
      { code: 'constraint_failed', subject: 'check:lint' },
      { code: 'constraint_failed', subject: 'host:protected-paths' }
    ]
  })
]

function listed(overrides: Partial<LoopResultComparison>): LoopCheckpointList {
  return {
    checkpoints: results.map(({ checkpoint }) => checkpointView(checkpoint)),
    restores: [],
    effects: [],
    comparison: comparisonOf(results, overrides)
  }
}
const asking = listed({
  selection: { kind: 'ask', reason: 'choice_not_authorized', options: [1, 2] }
})
const preferring = (
  checkpoint: number,
  reason: 'user_choice' | 'configured_order'
): LoopCheckpointList =>
  listed({
    selection: { kind: 'selected', checkpoint, reason },
    choice: reason === 'user_choice' ? { checkpoint, at: 1 } : null
  })

function renderResults(
  overrides: Partial<LoopSnapshot> = {},
  capabilities: readonly string[] = HOST
): void {
  const loop = makeAdaptiveLoop(
    tradeoffObjective,
    null,
    {
      state: 'completed',
      resultQuestion: { reason: 'choice_not_authorized', options: 2 },
      ...overrides
    },
    {
      goal: {
        constraints: [
          { id: 'lint', probe: { kind: 'command', command: 'pnpm lint', timeoutSeconds: 60 } }
        ]
      }
    }
  )
  const { adaptive } = loop.config
  if (!adaptive) {
    throw new Error('the fixture loop has no goal')
  }
  render(
    <LoopResults
      loop={loop}
      adaptive={adaptive}
      host={LOCAL_LOOP_HOST}
      capabilities={capabilities}
    />
  )
}

const row = async (checkpoint: number): Promise<HTMLElement> =>
  screen.findByRole('listitem', { name: `Checkpoint ${checkpoint}` })

beforeEach(() => {
  checkpoints.mockReset().mockResolvedValue(asking)
  chooseCheckpoint.mockReset().mockResolvedValue(asking)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { loops: { checkpoints, chooseCheckpoint } }
  })
})

afterEach(cleanup)

describe('LoopResults', () => {
  it('opens on its own for a question and shows what is unknown as unknown', async () => {
    renderResults()
    expect(
      await screen.findByText('2 results each do better on something. Choose the one you prefer.')
    ).toBeInTheDocument()
    const partial = within(await row(2))
    expect(partial.getByText('Not measured')).toBeInTheDocument()
    expect(partial.getByText('Loop cost so far: at least $0.40')).toBeInTheDocument()
    expect(screen.queryByText('Preferred')).not.toBeInTheDocument()
  })

  it('says why each other result is out, and offers only those that pass every hard check', async () => {
    renderResults()
    fireEvent.click(await screen.findByRole('button', { name: 'Not in the running' }))
    const beaten = within(await row(3))
    expect(
      beaten.getByText(
        'Checkpoint 1 is at least as good on everything and better on Quality, Duration.'
      )
    ).toBeInTheDocument()
    expect(beaten.getByRole('button', { name: 'Choose' })).toBeEnabled()
    const failed = within(await row(4))
    expect(failed.getByText('pnpm lint failed.')).toBeInTheDocument()
    expect(failed.getByText('It touched protected files.')).toBeInTheDocument()
    expect(failed.queryByRole('button', { name: 'Choose' })).not.toBeInTheDocument()
  })

  it('records a choice, reads again, and lets it be cleared', async () => {
    renderResults()
    fireEvent.click(within(await row(2)).getByRole('button', { name: 'Choose' }))
    expect(chooseCheckpoint).toHaveBeenCalledWith('loop-1', 2)
    checkpoints.mockResolvedValue(preferring(2, 'user_choice'))
    await waitFor(() => expect(checkpoints).toHaveBeenCalledTimes(2))
    expect(await screen.findByText('You chose this.')).toBeInTheDocument()
    expect(
      screen.getByText('Its files are kept. Nothing in the workspace changed.')
    ).toBeInTheDocument()
    fireEvent.click(within(await row(2)).getByRole('button', { name: 'Clear choice' }))
    expect(chooseCheckpoint).toHaveBeenLastCalledWith('loop-1', null)
  })

  it('lets a lapsed choice be cleared, and its files chosen again after a new measurement', async () => {
    const again = comparedResult(5, [85, 20], { replaces: [2] })
    checkpoints.mockResolvedValue({
      ...asking,
      comparison: comparisonOf([comparedResult(1, [90, 30]), again], {
        selection: { kind: 'ask', reason: 'choice_no_longer_valid', options: [1, 5] },
        choice: { checkpoint: 2, at: 1 }
      })
    })
    renderResults({ resultQuestion: { reason: 'choice_no_longer_valid', options: 2 } })
    expect(within(await row(5)).getByRole('button', { name: 'Choose' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'Clear choice' }))
    expect(chooseCheckpoint).toHaveBeenCalledWith('loop-1', null)
    await waitFor(() => expect(checkpoints).toHaveBeenCalledTimes(2))
  })

  it('keeps the refusal of a choice on screen', async () => {
    chooseCheckpoint.mockRejectedValue(
      new Error("Checkpoint 2 can't be chosen: its files are gone")
    )
    renderResults()
    fireEvent.click(within(await row(2)).getByRole('button', { name: 'Choose' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('its files are gone')
  })

  it('shows a result the order picked, and restores nothing while the loop runs', async () => {
    checkpoints.mockResolvedValue(preferring(1, 'configured_order'))
    renderResults({ state: 'running', resultQuestion: undefined })
    fireEvent.click(screen.getByRole('button', { name: 'Results' }))
    const preferred = within(await row(1))
    expect(preferred.getByText('Preferred')).toBeInTheDocument()
    expect(preferred.getByText('It comes first in your order.')).toBeInTheDocument()
    expect(preferred.queryByRole('button', { name: 'Clear choice' })).not.toBeInTheDocument()
    const preview = preferred.getByRole('button', { name: 'Preview restore' })
    expect(preview).toBeDisabled()
    expect(preview).toHaveAccessibleDescription('Pause the loop first.')
  })

  it('names what an older host is missing and asks it for nothing', () => {
    renderResults({}, [LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY])
    expect(
      screen.getByText(
        "This host's Quirky version can't compare results. Update Quirky on the host."
      )
    ).toBeInTheDocument()
    expect(checkpoints).not.toHaveBeenCalled()
  })
})
