import type { OwnershipMap } from '@quirky/plugin-sdk/ownership'
import type {
  Change,
  Consultation,
  Guidance,
  Requirement,
  RequirementItem,
  Rule
} from '../store/ownership-records'
import { needsPerson } from './change-requirements'
import { guidanceOf } from './mapped-guidance'

export type Coverage = {
  domain: string
  covered: boolean
  by: { kind: 'rule' | 'decision' | 'exception'; reference: string }[]
  /** Why it isn't covered, or what a person overrode. */
  reasons: string[]
}

export function currentGuidance(map: OwnershipMap | null): Map<string, string> {
  return new Map(
    map?.mechanisms.map((mechanism) => {
      const { mechanism: id, digest } = guidanceOf(mechanism)
      return [id, digest]
    })
  )
}

export function isCurrent(guidance: readonly Guidance[], current: Map<string, string>): boolean {
  return guidance.every(({ mechanism, digest }) => current.get(mechanism) === digest)
}

function ruleFor(
  item: RequirementItem,
  domain: string,
  rules: readonly Rule[],
  current: Map<string, string>
): Rule | undefined {
  // Contracts, mapped writers and second implementations always need a decision.
  if (!['internal', 'dependency'].includes(item.class) || item.reasons.length > 0) {
    return undefined
  }
  return rules.find(
    (rule) =>
      rule.domain === domain &&
      rule.state === 'active' &&
      isCurrent(rule.basis, current) &&
      (item.mechanism
        ? rule.mechanisms.includes(item.mechanism)
        : item.paths.every((path) =>
            rule.paths.some((prefix) =>
              prefix.endsWith('/') ? path.startsWith(prefix) : prefix === path
            )
          ))
  )
}

export const isAgreement = ({ state, outcome }: Consultation) =>
  state === 'settled' && (outcome === 'approve' || outcome === 'constrain')
export const isPersonal = ({ answeredBy }: Consultation) =>
  answeredBy?.startsWith('person:') ?? false

/** Follows a delegated question to whoever ended up with it. */
export function finalConsultation(
  consultation: Consultation,
  all: readonly Consultation[]
): Consultation {
  const next =
    consultation.outcome === 'delegate'
      ? all.find(({ delegatedFrom }) => delegatedFrom === consultation.id)
      : undefined
  return next ? finalConsultation(next, all) : consultation
}

const isStillOpen = ({ state }: Consultation) =>
  !['settled', 'withdrawing', 'withdrawn'].includes(state)

/** Only a rule, a settled decision or a person's exception covers anything. Silence never does. */
export function coverageOf(
  requirement: Requirement,
  change: Pick<Change, 'exceptions' | 'implementers'>,
  rules: readonly Rule[],
  consultations: readonly Consultation[],
  current: Map<string, string>
): Coverage {
  const { domain, basis } = requirement
  const exception = change.exceptions.findLast(
    (entry) => entry.domain === domain && entry.basis === basis
  )
  if (exception) {
    return {
      domain,
      covered: true,
      by: [{ kind: 'exception', reference: basis.slice(0, 12) }],
      reasons: []
    }
  }
  const independent = (answer: Consultation) =>
    isPersonal(answer) || !change.implementers.domains.includes(answer.domain)
  const asked = consultations.filter(
    (entry) => entry.domain === domain && entry.delegatedFrom === null
  )
  const answers = asked
    .filter((entry) => entry.basis === basis)
    .map((entry) => finalConsultation(entry, consultations))
  const latest = answers.findLast(({ state }) => state !== 'withdrawn')
  if (
    latest &&
    isAgreement(latest) &&
    independent(latest) &&
    (isPersonal(latest) || !needsPerson(requirement))
  ) {
    return {
      domain,
      covered: true,
      by: [{ kind: 'decision', reference: latest.id }],
      reasons: []
    }
  }

  const answeredPlans = asked
    .map((entry) => finalConsultation(entry, consultations))
    .filter((entry) => entry.phase === 'plan' && entry.state === 'settled')
  const by = needsPerson(requirement)
    ? []
    : requirement.items.map((item): Coverage['by'][number] | null => {
        const rule = ruleFor(item, domain, rules, current)
        if (rule) {
          return { kind: 'rule', reference: rule.id }
        }
        const plan =
          item.class === 'dependency' && item.planned && item.reasons.length === 0
            ? answeredPlans.findLast(({ agreed }) =>
                agreed.some(({ mechanism }) => mechanism === item.mechanism)
              )
            : undefined
        return plan && isAgreement(plan) && independent(plan) && isCurrent(plan.agreed, current)
          ? { kind: 'decision', reference: plan.id }
          : null
      })
  // An objection outranks a rule that would otherwise cover the same work.
  if (by.length > 0 && !latest && by.every((entry) => entry !== null)) {
    const unique = new Map(by.map((entry) => [entry.reference, entry]))
    return { domain, covered: true, by: [...unique.values()], reasons: [] }
  }

  const reasons: string[] = []
  if (latest && isStillOpen(latest)) {
    reasons.push(
      latest.overdue
        ? 'overdue'
        : latest.answerBy === 'owner'
          ? 'waiting_for_person'
          : 'waiting_for_owner'
    )
    if (latest.blocked) {
      reasons.push(`not_asked:${latest.blocked}`)
    }
  } else if (latest && isAgreement(latest)) {
    reasons.push(independent(latest) ? 'needs_person' : 'self_review')
  } else if (latest?.outcome) {
    reasons.push(`answered:${latest.outcome}`)
  } else if (asked.some((entry) => entry.phase === requirement.phase && isAgreement(entry))) {
    reasons.push('approval_outdated')
  } else {
    reasons.push('not_consulted')
  }
  return {
    domain,
    covered: false,
    by: [],
    reasons: [
      ...reasons,
      ...new Set(requirement.items.map((item) => item.class)),
      ...requirement.conflicts.map((id) => `conflict:${id}`)
    ]
  }
}
