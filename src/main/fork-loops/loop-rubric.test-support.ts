import { vi } from 'vitest'
import type { LoopRubric } from '../../shared/fork-loops/loop-rubric'
import type { RubricCriterion } from '../../shared/fork-loops/rubric-assessment'
import type { LoopCallUsage } from './loop-call-meter'
import type { LoopEvaluatorReply, LoopEvaluatorRequest } from './loop-evaluator'

export const BRIEF = 'Usage rose 12% in May, according to the finance report [1].'

export const SOURCES: RubricCriterion = {
  id: 'sources',
  name: 'Every claim names a source',
  role: 'mandatory',
  anchors: [
    { score: 0, observable: 'A claim has no source' },
    { score: 1, observable: 'Every claim has a source' }
  ],
  passAt: 1,
  evidence: ['text']
}

export function rubricOf(
  criteria: RubricCriterion[] = [SOURCES],
  overrides: Partial<LoopRubric> = {}
): LoopRubric {
  return {
    rubric: { version: 1, id: 'brief', revision: 1, criteria, minimumScored: 0 },
    artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
    maxSamples: 1,
    pairwise: false,
    ...overrides
  }
}

export function scored(score: number | null, quote = BRIEF, artifactId = 'brief') {
  return { score, evidence: [{ artifactId, quote }], rationale: 'SECRET-RATIONALE' }
}

/** Answers in turn, on the result line each prompt asks for. A null reply is an outage. */
export function scriptedAssessor(replies: (Record<string, unknown> | null)[]) {
  const usage: LoopCallUsage = { costUsd: 0.01, quality: 'reported' }
  const prompts: string[] = []
  return {
    prompts,
    run: vi.fn(async ({ input }: LoopEvaluatorRequest): Promise<LoopEvaluatorReply> => {
      prompts.push(input)
      const reply = replies.shift()
      const nonce = /RESULT-([0-9a-f]+):/.exec(input)?.[1]
      return reply
        ? { ok: true, stdout: `RESULT-${nonce}: ${JSON.stringify(reply)}`, usage, model: 'judge-1' }
        : { ok: false, error: 'exited with code 1' }
    })
  }
}
