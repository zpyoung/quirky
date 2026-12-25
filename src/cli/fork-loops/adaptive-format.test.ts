import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop,
  makeExplanation,
  olderHostExpectation,
  olderHostWithResult,
  pendingRestore
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { IterationDetail } from '../../shared/fork-loops/api'
import { LOOPS_DECISIONS_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { HandlerContext } from '../dispatch'
import { formatLoopIterations } from './adaptive-format'
import { LOOP_DECISION_HANDLERS } from './decision-commands'
import { formatLoopDetail, formatLoopStatus } from './format'

const SECRET = 'API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
const callMock = vi.fn()

function pausedForDecision(overrides: Partial<LoopSnapshot> = {}): LoopSnapshot {
  return makeAdaptiveLoop(completeObjective, makeExplanation(), {
    state: 'paused',
    pauseReason: 'ask-before-next',
    ownerDecisions: { pending: pendingRestore },
    ...overrides
  })
}

function decide(loop: LoopSnapshot, answer: 'approve' | 'decline'): Promise<unknown> {
  callMock.mockImplementation(async (method: string) => ({
    id: 'rpc-1',
    ok: true,
    result: method === 'status.get' ? { capabilities: [LOOPS_DECISIONS_RUNTIME_CAPABILITY] } : loop
  }))
  return Promise.resolve(
    LOOP_DECISION_HANDLERS['loop decide']({
      flags: new Map<string, string | boolean>([
        ['loop-id', loop.id],
        ['decision', pendingRestore.id],
        [answer, true]
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handlers under test call only client.call; RuntimeClient's other members are unused.
      client: { call: callMock } as unknown as HandlerContext['client'],
      cwd: '/repo',
      json: false
    })
  )
}

const answersSent = () => callMock.mock.calls.filter(([method]) => method === 'loops:decide')

afterEach(() => {
  callMock.mockReset()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('loop show for a loop with a goal', () => {
  it('prints an unmeasured reading as missing, never as zero', () => {
    const text = formatLoopDetail(makeAdaptiveLoop(improveObjective, makeExplanation()))
    expect(text).toContain('Baseline: No reading  Now: No reading  Best: No reading')
  })

  it('shows the result of an older host and offers no answer it would refuse', () => {
    const text = formatLoopDetail(olderHostWithResult.loop, olderHostWithResult.capabilities)
    for (const result of olderHostExpectation.resultText) {
      expect(text).toContain(result)
    }
    expect(text).toContain(olderHostExpectation.reasonText)
    expect(text).not.toContain('loop decide')
  })

  it('prints a decline command, and approval only when the host can carry it out', () => {
    const blocked = { ...pendingRestore, approvalBlocked: 'recovery-unsupported' as const }
    const capabilities = [LOOPS_DECISIONS_RUNTIME_CAPABILITY]
    const text = formatLoopDetail(
      pausedForDecision({ ownerDecisions: { pending: blocked } }),
      capabilities
    )
    expect(text).toContain('quirky loop decide loop-1 --decision decision-1 --decline')
    expect(text).not.toContain('--approve')
    expect(formatLoopDetail(pausedForDecision(), capabilities)).toContain('--approve')
  })

  it('removes secrets from what a check printed', () => {
    const explained = makeAdaptiveLoop(completeObjective, makeExplanation({ detail: SECRET }))
    expect(formatLoopDetail(explained)).not.toContain('abcdefghijklmnopqrstuvwxyz')
  })

  it('removes secrets from the pause detail of a goal, and leaves a Standard one as it is', () => {
    const paused = {
      state: 'paused' as const,
      pauseReason: 'measurement-unavailable' as const,
      pauseDetail: SECRET
    }
    const loop = makeAdaptiveLoop(completeObjective, null, paused)
    expect(formatLoopDetail(loop)).not.toContain('abcdefghijklmnopqrstuvwxyz')
    delete loop.config.adaptive
    expect(formatLoopDetail(loop)).toContain(`Detail: ${SECRET}`)
  })

  it('lists every protected path that paused a loop', () => {
    const pauseDetail = Array.from({ length: 30 }, (_, n) => `secrets/file-${n}.pem`).join(', ')
    const loop = makeAdaptiveLoop(completeObjective, null, {
      state: 'paused',
      pauseReason: 'protected-path',
      pauseDetail
    })
    expect(formatLoopDetail(loop)).toContain(`Detail: ${pauseDetail}`)
  })

  it('does not call a loop completed without saying the result is unproven', () => {
    const ended = makeAdaptiveLoop(completeObjective, makeExplanation(), { state: 'completed' })
    expect(formatLoopStatus(ended)).toBe('completed (Result unknown)')
  })
})

describe('loop iterations', () => {
  it('keeps evidence, recommendation, action and reason apart', () => {
    const iteration: IterationDetail = {
      n: 3,
      attempt: 0,
      startedAt: 0,
      endedAt: 1,
      endReason: 'settled',
      costUsd: null,
      check: null,
      evaluator: null,
      outputTail: null,
      diff: null,
      treeBefore: null,
      treeAfter: null,
      markers: [],
      protectedPathHits: [],
      checkpointCommit: null,
      adaptive: {
        observations: [
          {
            seq: 1,
            at: 1,
            signalId: 'check-1',
            objectiveRevision: 1,
            reliability: 'unavailable',
            value: { kind: 'unknown', reason: SECRET }
          }
        ],
        decision: { at: 2, explanation: makeExplanation() }
      }
    }
    const text = formatLoopIterations([iteration])
    expect(text).toContain('Measured: check-1  Not measured')
    expect(text).toContain('Recommended: Not recorded')
    expect(text).toContain('Did: iterating')
    expect(text).toContain('Why: The parser tests still fail.')
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz')
  })
})

describe('loop decide', () => {
  it('declines without asking and says the loop is still paused', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await decide(pausedForDecision(), 'decline')
    expect(answersSent()).toEqual([
      ['loops:decide', { loopId: 'loop-1', decisionId: 'decision-1', answer: 'decline' }]
    ])
    expect(log.mock.calls.flat().join('\n')).toContain('stays paused')
  })

  it("refuses approval from the loop's own terminal and without a person at one", async () => {
    vi.stubEnv('QUIRKY_PANE_KEY', 'tab-1:leaf-1')
    const own = pausedForDecision({ tab: { tabId: 'tab-1', paneKey: 'tab-1:leaf-1' } })
    await expect(decide(own, 'approve')).rejects.toThrow(/own terminal can't approve/)

    vi.stubEnv('QUIRKY_PANE_KEY', 'tab-2:leaf-2')
    await expect(decide(own, 'approve')).rejects.toThrow(/Only a person at a terminal/)
    expect(answersSent()).toEqual([])
  })
})
