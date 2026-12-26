import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  completeObjective,
  improveObjective,
  makeAdaptiveLoop,
  makeExplanation,
  olderHostExpectation,
  olderHostWithResult,
  pendingRestore,
  rubricExplanation,
  rubricObjective,
  unlabelledObjective
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { IterationDetail } from '../../shared/fork-loops/api'
import {
  LOOPS_BUDGET_RUNTIME_CAPABILITY,
  LOOPS_DECISIONS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { LoopRubricJudgmentView } from '../../shared/fork-loops/loop-rubric-judgment'
import type { HandlerContext } from '../dispatch'
import { formatLoopIterations } from './adaptive-format'
import { LOOP_DECISION_HANDLERS } from './decision-commands'
import { formatLoopDetail, formatLoopStatus } from './format'

const SECRET = 'API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
const callMock = vi.fn()
const completeConfig: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: completeObjective
}

function pausedForDecision(overrides: Partial<LoopSnapshot> = {}): LoopSnapshot {
  return makeAdaptiveLoop(completeObjective, makeExplanation(), {
    state: 'paused',
    pauseReason: 'ask-before-next',
    ownerDecisions: { pending: pendingRestore },
    ...overrides
  })
}

function decide(
  loop: LoopSnapshot,
  answer: 'approve' | 'decline',
  capabilities: readonly string[] = [LOOPS_DECISIONS_RUNTIME_CAPABILITY]
): Promise<unknown> {
  callMock.mockImplementation(async (method: string) => ({
    id: 'rpc-1',
    ok: true,
    result: method === 'status.get' ? { capabilities } : loop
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

  it('removes secrets from what the agent of a goal asks, and keeps the whole question', () => {
    const question = `${'Which database should I use? '.repeat(10)}Now ${SECRET} is set.`
    const asked = makeAdaptiveLoop(completeObjective, null, {
      state: 'paused',
      pauseReason: 'agent-decide',
      pendingQuestion: { kind: 'decide', text: question }
    })
    const text = formatLoopDetail(asked)
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz')
    expect(text).toContain('is set.')
    delete asked.config.adaptive
    expect(formatLoopDetail(asked)).toContain(question)
  })

  it('says what an unmeasured cost needs, and how to answer it', () => {
    const text = formatLoopDetail(
      makeAdaptiveLoop(completeObjective, null, {
        state: 'paused',
        pauseReason: 'ask-before-next',
        pauseDetail: 'usage-unmeasured'
      }),
      [LOOPS_BUDGET_RUNTIME_CAPABILITY]
    )
    expect(text).toContain("Next: Say what to count for the usage that wasn't measured")
    expect(text).toContain('quirky loop accept-usage loop-1 --operation <operationId>')
    expect(text).toContain("Detail: Some usage wasn't measured.")
    expect(text).not.toContain('Detail: usage-unmeasured')
  })

  it('says what a person has to do for a rubric, in the pause and in the reason', () => {
    const code = 'person_needed:evidence_missing:text:too_large'
    const detail = `0 of 1 required signals pass; missing tests unavailable (${code})`
    const paused = {
      state: 'paused' as const,
      pauseReason: 'measurement-unavailable' as const,
      pauseDetail: detail
    }
    const text = formatLoopDetail(
      makeAdaptiveLoop(completeObjective, makeExplanation({ detail }), paused)
    )
    expect(text).toContain('Detail: A file: this evidence is too large for the judge.')
    expect(text).toMatch(/Why: 0 of 1 required signals pass; .*this evidence is too large/)
    expect(text).not.toContain('person_needed')
  })

  it('names the pause of a goal in words, and leaves that of a Standard loop as it is', () => {
    const loop = makeAdaptiveLoop(completeObjective, null, {
      state: 'paused',
      pauseReason: 'cap-time',
      pauseDetail: 'deadline-passed'
    })
    expect(formatLoopStatus(loop)).toContain('paused: time cap reached')
    expect(formatLoopDetail(loop)).not.toContain('deadline-passed')
    delete loop.config.adaptive
    expect(formatLoopStatus(loop)).toBe('paused: cap-time')
    expect(formatLoopDetail(loop)).toContain('Detail: deadline-passed')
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

const observed = {
  seq: 1,
  at: 1,
  signalId: 'check-1',
  objectiveRevision: 1,
  reliability: 'deterministic' as const,
  value: { kind: 'pass' as const }
}

function iterationWith(adaptive: IterationDetail['adaptive']): IterationDetail {
  return {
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
    adaptive
  }
}

describe('loop iterations', () => {
  it('keeps evidence, recommendation, action and reason apart', () => {
    const iteration = iterationWith({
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
    })
    const text = formatLoopIterations([iteration], completeConfig)
    expect(text).toContain('Measured: Parser tests  Not measured')
    expect(text).toContain('Recommended: Not recorded')
    expect(text).toContain('Did: iterating')
    expect(text).toContain('Why: The parser tests still fail.')
    expect(text).not.toContain('abcdefghijklmnopqrstuvwxyz')
  })

  it('says why a rubric failed without its code', () => {
    const value = { kind: 'fail' as const, detail: 'mandatory_failed:criterion-1' }
    const detail = {
      observations: [{ ...observed, signalId: 'rubric-1', value }],
      decision: { at: 2, explanation: { ...rubricExplanation(), outcome: 'best-effort' as const } }
    }
    const text = formatLoopIterations(
      [iterationWith(detail)],
      { ...completeConfig, objective: rubricObjective },
      1
    )
    expect(text).toMatch(/Measured: Greeting {2}Fail$/m)
    expect(text).toContain('Why: 0 of 1 required signals pass; missing Greeting: failed')
    expect(text).not.toContain('mandatory_failed')
    expect(text).toContain('Did: best effort')
  })

  it('prints what the budget rules advised apart from what the loop did', () => {
    const recommendation = {
      rule: 'B6' as const,
      granted: false,
      explanation: '',
      gainPerDollar: null
    }
    const detail = {
      observations: [],
      decision: { at: 2, explanation: makeExplanation() },
      recommendation
    }
    const text = formatLoopIterations([iterationWith(detail)], completeConfig)
    expect(text).toContain(
      "Recommended: Don't start another attempt. The last measured attempts used one approach and gained nothing."
    )
    expect(text).toContain('Did: iterating')
  })

  it('names an unlabelled check by its command, and an earlier goal by what ran then', () => {
    const detail = {
      observations: [
        observed,
        {
          ...observed,
          seq: 2,
          source: { kind: 'command' as const, subject: 'pnpm test old-parser' }
        }
      ],
      decision: null
    }
    const goal = { ...completeConfig, objective: unlabelledObjective }
    const text = formatLoopIterations([iterationWith(detail)], goal)
    expect(text).toContain('Measured: pnpm test parser  Pass')
    expect(text).toContain('Measured: pnpm test old-parser  Pass')
    expect(text).not.toContain('check-1')
  })

  it('prints why a rubric judged as it did and what it could not see', () => {
    const judgment: LoopRubricJudgmentView = {
      id: 'judgment-1',
      signalId: 'rubric-1',
      rubricId: 'loop-rubric',
      rubricRevision: 2,
      objectiveRevision: 1,
      at: 1,
      outcome: 'fail',
      reasons: ['mandatory_failed:criterion-1'],
      criteria: [
        {
          id: 'criterion-1',
          name: 'Covers the empty file',
          role: 'mandatory',
          status: 'fail',
          reason: null,
          disagreement: false,
          missingEvidence: [
            { kind: 'test-report', code: 'not_found' },
            { kind: 'screenshot', code: 'too_large' }
          ],
          score: 0,
          rationale: 'Nothing calls the parser with an empty file.',
          evidence: ['report-1']
        },
        {
          id: 'criterion-2',
          name: 'Reads well',
          role: 'scored',
          status: 'pass',
          reason: null,
          disagreement: false,
          missingEvidence: [],
          score: 3,
          rationale: null,
          evidence: []
        }
      ],
      artifacts: [
        { id: 'report-1', kind: 'text', digest: 'a', unavailable: null, path: 'docs/report.md' },
        { id: 'page', kind: 'screenshot', digest: null, unavailable: 'too_large', path: 'page.png' }
      ],
      assessor: { binary: 'claude', model: null },
      promptVersion: 3,
      missedPictures: true,
      calls: { count: 1, costUsd: 0.004, unmeasured: 0 }
    }
    const text = formatLoopIterations(
      [iterationWith({ observations: [], decision: null, judgments: [judgment] })],
      completeConfig
    )
    expect(text).toContain('Because: Covers the empty file failed.')
    expect(text).toContain('fail  Covers the empty file\n')
    expect(text).toContain('pass  Reads well  score 3')
    expect(text).toContain('Nothing calls the parser with an empty file.')
    expect(text).toContain('Read: docs/report.md')
    expect(text).toContain('Missing: output of the checks\n')
    expect(text).toContain('Could not be used: page.png (too large)')
    expect(text).toContain('the judge did not get to see every picture')
    expect(text).toContain(
      'Judged by claude, rubric version 2, judge prompt version 3: 1 model call'
    )
    expect(text).toContain('$0.004')
  })
})

describe('loop decide', () => {
  it.each(['approve', 'decline'] as const)(
    'gives an older host its shared reason and sends it nothing: %s',
    async (answer) => {
      const { loop, capabilities } = olderHostWithResult
      await expect(decide(loop, answer, capabilities)).rejects.toMatchObject({
        code: 'incompatible_runtime',
        message: olderHostExpectation.reasonText
      })
      expect(callMock.mock.calls).toEqual([['status.get']])
    }
  )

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
