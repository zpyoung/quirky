// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoopAttempt } from '../../../../shared/fork-loops/loop-attempt'
import type { LoopAttemptReport } from '../../../../shared/fork-loops/loop-attempt-report'
import { LOCAL_LOOP_HOST } from '../loop-host'
import { LoopAttemptTimeline } from './LoopAttemptTimeline'

const readAttempts = vi.fn<() => Promise<LoopAttemptReport>>()
const scope = { objectiveRevision: 'r1', queueItemId: null, measureDefinition: null }
let previousApi: unknown

function attempt(overrides: Partial<LoopAttempt> = {}): LoopAttempt {
  return {
    version: 1,
    loopId: 'loop-1',
    n: 1,
    attempt: 0,
    scope,
    input: { identity: null, parentCheckpoint: null, restored: false, steered: false },
    claimed: { hypothesis: null, approach: null },
    verified: {
      observations: [],
      measurement: null,
      delta: null,
      failureSignature: null,
      treeAfter: null,
      changedPaths: null,
      inScope: null
    },
    activity: 'work',
    time: { startedAt: 0, endedAt: 1, activeMs: 65_000, externalWaitMs: 0 },
    cost: { micros: 300_000, quality: 'reported', operationIds: [] },
    evidence: [],
    disposition: 'unchanged',
    actionTaken: null,
    dropped: { observations: 0, evidence: 0, operationIds: 0 },
    ...overrides
  }
}

async function openTimeline(report: Partial<LoopAttemptReport>): Promise<void> {
  readAttempts.mockResolvedValue({ version: 1, attempts: [], omitted: 0, findings: [], ...report })
  render(<LoopAttemptTimeline loopId="loop-1" host={LOCAL_LOOP_HOST} version="1" />)
  fireEvent.click(screen.getByRole('button', { name: 'Attempts' }))
  await vi.waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
}

beforeEach(() => {
  previousApi = window.api
  readAttempts.mockReset()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { loops: { attempts: readAttempts } }
  })
})

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
})

describe('LoopAttemptTimeline', () => {
  it("keeps the agent's claim apart from the host's result and redacts it", async () => {
    await openTimeline({
      attempts: [
        attempt({ claimed: { hypothesis: null, approach: 'Fixed it with GITHUB_TOKEN=abc123xyz' } })
      ]
    })
    expect(screen.getByText('No real change')).toBeInTheDocument()
    expect(screen.getByText(/^Agent said: Fixed it with/)).toBeInTheDocument()
    expect(screen.queryByText(/abc123xyz/)).not.toBeInTheDocument()
  })

  it('shows time and cost nobody measured as unmeasured', async () => {
    await openTimeline({
      attempts: [
        attempt({
          disposition: 'interrupted',
          time: {
            startedAt: 0,
            endedAt: 1,
            activeMs: 0,
            activeMsUnknown: true,
            externalWaitMs: 0
          },
          cost: { micros: null, quality: 'unavailable', operationIds: [] }
        })
      ]
    })
    expect(screen.getByText('time not measured · cost not measured')).toBeInTheDocument()
  })

  it('does not show an estimated cost as a measured one', async () => {
    await openTimeline({
      attempts: [attempt({ cost: { micros: 300_000, quality: 'estimated', operationIds: [] } })]
    })
    expect(screen.getByText(/About \$0\.30/)).toBeInTheDocument()
  })

  it('presents a finding as advice with its confidence', async () => {
    await openTimeline({
      findings: [
        {
          version: 1,
          signal: 'fixation',
          scope,
          confidence: 'medium',
          evidence: {
            basis: 'claimed-approach',
            attempts: [
              { n: 2, attempt: 0 },
              { n: 3, attempt: 0 }
            ],
            reference: null,
            latest: null
          },
          minimumWindow: 4,
          missingEvidence: [],
          clearedBy: [],
          olderAttemptsDropped: 0
        }
      ]
    })
    expect(screen.getByText("Advice from Quirky. It doesn't change the loop.")).toBeInTheDocument()
    expect(screen.getByText('medium confidence · #2, #3')).toBeInTheDocument()
  })
})
