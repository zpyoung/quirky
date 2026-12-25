import { describe, expect, it } from 'vitest'
import { makeExplanation, rubricExplanation, rubricObjective } from './adaptive-loop.test-fixture'
import type { AdaptiveLoopConfig } from './adaptive-objective'
import { currentReason, iterationReason } from './adaptive-signal-name'
import { loopReasonText } from './loop-reason-text'

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: rubricObjective
}
const [rubricSignal] = rubricObjective.signals
const START = '0 of 1 required signals pass; missing'

const shown = (explanation: Parameters<typeof currentReason>[1]): string =>
  currentReason(adaptive, explanation, loopReasonText)

describe('the reason of a goal with a rubric', () => {
  it('says once what failed, by its title', () => {
    expect(shown(rubricExplanation())).toBe(`${START} Greeting: failed`)
  })

  it('names the criterion when the check is called something else', () => {
    const labelled = { ...rubricSignal, label: 'Quality' }
    const objective = { ...rubricObjective, signals: [labelled] }
    expect(currentReason({ ...adaptive, objective }, rubricExplanation(), loopReasonText)).toBe(
      `${START} Quality: failed (Greeting failed.)`
    )
  })

  it.each([
    ['incumbent_not_verified', "The earlier version couldn't be judged against the rubric."],
    ['tone_too_cold:criterion-1', 'tone too cold, Greeting'],
    ['exit code 2', 'exit code 2']
  ])('words %s and keeps everything else', (detail, sentence) => {
    expect(shown(rubricExplanation('unavailable', detail))).toBe(
      `${START} Greeting: couldn't be measured (${sentence})`
    )
  })

  it('words a code that was cut short with the text', () => {
    const { detail, unmet } = rubricExplanation('failed', 'scored_below_minimum')
    const cut = detail.slice(0, detail.indexOf('_minimum'))
    expect(shown({ detail: cut, unmet })).toContain('Greeting: failed (scored below')
  })

  it('does not read a code into what an evaluator wrote', () => {
    const detail = 'the function (parse_args) has no test'
    expect(shown(makeExplanation({ detail }))).toBe(detail)
  })

  it('takes the title from the judgment once the goal has changed', () => {
    const reason = (names: string[]): string =>
      iterationReason(
        adaptive,
        rubricExplanation(),
        {
          observations: [],
          judgments: names.map((name) => ({
            signalId: 'rubric-1',
            criteria: [
              {
                id: 'criterion-1',
                name,
                role: 'mandatory',
                status: 'fail',
                reason: null,
                disagreement: false,
                missingEvidence: [],
                score: 0,
                rationale: null,
                evidence: []
              }
            ]
          }))
        },
        2,
        loopReasonText
      )
    expect(reason(['Old greeting'])).toBe(`${START} rubric-1: failed (Old greeting failed.)`)
    expect(reason([])).toBe(`${START} rubric-1: failed (criterion-1 failed.)`)
  })
})
