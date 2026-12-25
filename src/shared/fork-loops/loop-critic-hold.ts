import type { ObjectiveAssessment } from './adaptive-assessment'
import type { UnmetItem } from './adaptive-observation'
import type { LoopCriticVerdict } from './loop-agent-gate'

/** The id a critic's review is filed under. No signal can take it: ids start with a letter or digit. */
export const CRITIC_SIGNAL_ID = '#critic'

export const CRITIC_ROUNDS_USED = 'critic-rounds-used'
export const CRITIC_UNAVAILABLE = 'critic-unavailable'

function withUnmet(
  assessment: ObjectiveAssessment,
  next: ObjectiveAssessment['next'],
  status: UnmetItem['status'],
  detail: string
): ObjectiveAssessment {
  return {
    ...assessment,
    next,
    detail: `${assessment.detail}; ${detail}`,
    unmet: [...assessment.unmet, { kind: 'signal', id: CRITIC_SIGNAL_ID, status, detail }]
  }
}

function openFindings(count: number): string {
  return `the critic has ${count} open ${count === 1 ? 'finding' : 'findings'}`
}

/** Holds back work that everything else accepts. Whatever wasn't accepted comes back unchanged. */
export function heldByCritic(
  assessment: ObjectiveAssessment,
  verdict: LoopCriticVerdict | null
): ObjectiveAssessment {
  if (assessment.next.kind !== 'accept' || verdict === null) {
    return assessment
  }
  switch (verdict.kind) {
    case 'clear':
      return assessment
    case 'review':
      return withUnmet(
        assessment,
        { kind: 'observe', signals: [CRITIC_SIGNAL_ID], reason: 'verify' },
        'unobserved',
        'the critic has not reviewed this version'
      )
    case 'objected':
      return withUnmet(assessment, { kind: 'work' }, 'failed', openFindings(verdict.open))
    case 'rounds-used':
      return withUnmet(
        assessment,
        { kind: 'pause', reason: 'no-progress', detail: CRITIC_ROUNDS_USED },
        'failed',
        openFindings(verdict.open)
      )
    case 'unavailable':
      return withUnmet(
        assessment,
        { kind: 'pause', reason: 'measurement-unavailable', detail: CRITIC_UNAVAILABLE },
        'unavailable',
        `the critic gave no usable answer: ${verdict.reason}`
      )
  }
}
