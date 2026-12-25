import { z } from 'zod'
import { canonicalDigest } from '../evidence/canonical-digest'
import { decisionReason, sha256Schema, type DecisionReason } from '../evidence/evidence-records'
import type { SpendUsage } from './authorized-spend'
import type { Proposal } from './proposal-record'

/** A frozen experiment plan and how many independent issue families it plans. */
export const plannedTrialSchema = z.strictObject({
  planDigest: sha256Schema,
  units: z.number().int().positive()
})

type PlannedTrial = z.infer<typeof plannedTrialSchema>
type RetryChanges = Pick<Proposal, 'trialIdentity' | 'authorization' | 'links' | 'earlierTrials'>

/** A retry counts as a trial of its own. The digest of the one before links the two. */
function retryIdentity(previous: string, planDigest: string): string {
  return canonicalDigest('trial-retry-identity', [previous, planDigest])
}

export function isRetry({ earlierTrials }: Pick<Proposal, 'earlierTrials'>): boolean {
  return earlierTrials.length > 0
}

/** What the proposal's spend limit leaves after its earlier trials. */
export function spendableMicros({ spendLimitMicros, earlierTrials }: Proposal): number {
  return earlierTrials.reduce((left, { chargedMicros }) => left - chargedMicros, spendLimitMicros)
}

/** Usage nobody measured is charged at everything that was authorized. */
function chargedMicros(usage: SpendUsage | null, authorizedMicros: number): number {
  return !usage ||
    usage.limitMicros === null ||
    usage.remainingMicros === null ||
    usage.remainingIsUpperBound
    ? authorizedMicros
    : Math.max(0, usage.limitMicros - usage.remainingMicros)
}

/** Only an undecided result permits another trial, or one could repeat a lost trial until it wins. */
function undecidedCandidates(
  { links }: Proposal,
  planDigest: string
): { candidates: string[]; problem: string | null } {
  const results = links.verdicts.filter((verdict) => verdict.planDigest === planDigest)
  const candidates = results.flatMap(({ outcome, candidateDigest }) =>
    outcome === 'inconclusive' ? [candidateDigest] : []
  )
  const isDecided = candidates.length === 0 || results.some(({ outcome }) => outcome === 'eligible')
  return {
    candidates,
    problem:
      results.length < links.shortlisted.length
        ? 'verdict_outstanding'
        : isDecided
          ? 'trial_not_inconclusive'
          : null
  }
}

/** Replaces the active plan. Its results move out of `links`, where offers and judgements look. */
export function planRetry(
  proposal: Proposal,
  input: { trial: PlannedTrial; plan: PlannedTrial; usage: SpendUsage | null }
): { reasons: DecisionReason[]; changes?: RetryChanges } {
  const { trialIdentity, authorization, links, earlierTrials } = proposal
  const { trial, plan, usage } = input
  const active = links.planDigests.at(-1)
  if (!trialIdentity || !authorization || !links.operationId || active === undefined) {
    return { reasons: [decisionReason('nothing_to_repeat')] }
  }
  const { candidates, problem } = undecidedCandidates(proposal, active)
  const used = [...links.planDigests, ...earlierTrials.map(({ planDigest }) => planDigest)]
  const checks: [boolean, string, string | null][] = [
    [trial.planDigest !== active, 'plan_mismatch', trial.planDigest],
    [problem !== null, problem ?? '', null],
    [used.includes(plan.planDigest), 'plan_repeated', plan.planDigest],
    [plan.units <= trial.units, 'plan_not_larger', `${plan.units}/${trial.units}`]
  ]
  return {
    reasons: checks.flatMap(([isProblem, code, subject]) =>
      isProblem ? [decisionReason(code, subject)] : []
    ),
    changes: {
      trialIdentity: retryIdentity(trialIdentity, plan.planDigest),
      authorization: null,
      links: {
        ...links,
        operationId: null,
        shortlisted: links.shortlisted.filter((digest) => candidates.includes(digest)),
        planDigests: [...links.planDigests.slice(0, -1), plan.planDigest],
        verdicts: links.verdicts.filter(({ planDigest }) => planDigest !== active)
      },
      earlierTrials: [
        ...earlierTrials,
        {
          trialIdentity,
          operationId: links.operationId,
          planDigest: active,
          units: trial.units,
          chargedMicros: chargedMicros(usage, authorization.budgetMicros),
          verdicts: links.verdicts.filter(({ planDigest }) => planDigest === active)
        }
      ]
    }
  }
}
