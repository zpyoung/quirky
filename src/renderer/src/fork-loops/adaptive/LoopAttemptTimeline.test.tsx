// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { unlabelledObjective } from '../../../../shared/fork-loops/adaptive-loop.test-fixture'
import type {
  LoopAgentSessionView,
  LoopAgentsReport
} from '../../../../shared/fork-loops/loop-agent-report'
import type { LoopAttempt } from '../../../../shared/fork-loops/loop-attempt'
import { LOOP_ATTEMPT_ACTION } from '../../../../shared/fork-loops/loop-attempt-action'
import type { LoopAttemptReport } from '../../../../shared/fork-loops/loop-attempt-report'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { LOCAL_LOOP_HOST } from '../loop-host'
import { LoopAttemptTimeline } from './LoopAttemptTimeline'

const readAttempts = vi.fn<() => Promise<LoopAttemptReport>>()
const readAgents = vi.fn<() => Promise<LoopAgentsReport>>()
const onOpenIteration = vi.fn()
const scope = { objectiveRevision: '1', queueItemId: null, measureDefinition: null }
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

function endingAt(n: number, endedAt: number): LoopAttempt {
  return attempt({ n, time: { ...attempt().time, startedAt: endedAt - 10, endedAt } })
}

function agentSession(
  seq: number,
  agent: TuiAgent,
  startedAt: number,
  overrides: Partial<LoopAgentSessionView> = {}
): LoopAgentSessionView {
  return {
    seq,
    member: agent,
    agent,
    model: null,
    effort: null,
    permission: null,
    state: 'released',
    detail: null,
    startedAt,
    endedAt: null,
    ...overrides
  }
}

async function openTimeline(
  report: Partial<LoopAttemptReport>,
  namesAgents = false
): Promise<void> {
  readAttempts.mockResolvedValue({ version: 1, attempts: [], omitted: 0, findings: [], ...report })
  render(
    <LoopAttemptTimeline
      loopId="loop-1"
      host={LOCAL_LOOP_HOST}
      version="1"
      adaptive={{ version: 1, evidenceScope: 'loop', objective: unlabelledObjective }}
      revision={1}
      namesAgents={namesAgents}
      onOpenIteration={onOpenIteration}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Attempts' }))
  await vi.waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
}

beforeEach(() => {
  previousApi = window.api
  readAttempts.mockReset()
  readAgents.mockReset()
  onOpenIteration.mockReset()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { loops: { attempts: readAttempts, agents: readAgents } }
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

  it("shows what the host measured, what the loop did next and a way to the iteration's evidence", async () => {
    const recorded = attempt({
      n: 2,
      verified: {
        ...attempt().verified,
        observations: [
          {
            id: 'check-1',
            source: 'check',
            outcome: 'failed',
            reliability: 'stable',
            summary: 'exit 1'
          }
        ],
        measurement: null
      },
      evidence: [{ kind: 'check', ref: 'observation:1' }],
      actionTaken: 'paused: cap-cost'
    })
    await openTimeline({ attempts: [attempt(), recorded] })
    expect(screen.getByText('Quirky measured: pnpm test parser: Fail · exit 1')).toBeInTheDocument()
    expect(screen.getByText('Quirky measured: Not recorded')).toBeInTheDocument()
    expect(screen.getByText('Then: Paused. Cost cap reached')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show the evidence of iteration 2' }))
    expect(onOpenIteration.mock.calls).toEqual([[{ n: 2, attempt: 0 }]])
  })

  it('spells out a pause that only a newer host knows', async () => {
    await openTimeline({ attempts: [attempt({ actionTaken: 'paused: moon-phase' })] })
    expect(screen.getByText('Then: Paused. moon phase')).toBeInTheDocument()
  })

  it('words every step the loop can take next, and shows an unknown one as it is', async () => {
    const steps = [...Object.values(LOOP_ATTEMPT_ACTION), 'did something new']
    await openTimeline({
      attempts: steps.map((actionTaken, index) => attempt({ n: index + 1, actionTaken }))
    })
    const recorded = screen
      .getAllByText(/^Then: /)
      .map(({ textContent }) => textContent?.slice('Then: '.length) ?? '')
      .filter((text) => steps.includes(text))
    // the last one is a pause without its reason
    expect(recorded).toEqual(['did something new', LOOP_ATTEMPT_ACTION.pausedPrefix])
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

  it('says which agent and model made each attempt, and when that is not known', async () => {
    readAgents.mockResolvedValue({
      plan: { version: 1, exploration: 'new-approach', pool: [], maxChanges: 4 },
      summary: {
        level: 'new-approach',
        builder: { member: 'main', agent: 'codex', model: null, isMain: true, sinceIteration: 3 },
        changesUsed: 1,
        maxChanges: 4,
        changing: null,
        next: null,
        lastChange: null,
        openFindings: 0
      },
      members: [],
      sessions: [
        agentSession(1, 'claude', 100, { model: 'opus' }),
        agentSession(2, 'gemini', 200, { state: 'failed' }),
        agentSession(3, 'codex', 300)
      ],
      changes: [],
      reviews: [],
      findings: []
    })
    await openTimeline({ attempts: [endingAt(1, 50), endingAt(2, 250), endingAt(3, 350)] }, true)
    const [third, second, first] = screen
      .getAllByRole('listitem')
      .map(({ textContent }) => textContent)
    expect(third).toContain('Codex')
    expect(second).toContain('Claude · opus requested')
    expect(second).not.toContain('Gemini')
    expect(first).toContain('Agent not recorded')
  })

  it('still shows the attempts when the host can not say who made them', async () => {
    readAgents.mockRejectedValue(new Error('no answer'))
    await openTimeline({ attempts: [attempt()] }, true)
    expect(screen.getByText('No real change')).toBeInTheDocument()
    expect(screen.queryByText('Agent not recorded')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
