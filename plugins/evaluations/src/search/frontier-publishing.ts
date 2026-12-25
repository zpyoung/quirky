import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { configurationDigest } from '../evidence/evidence-records'
import type { ExperimentPlan } from '../experiments/experiment-plan'
import type { EvaluationRecords } from '../records/evaluation-records'
import { frontierEntriesFrom, frontierRulesKey, type FrontierRules } from './frontier-records'
import { frontierKey, publishFrontier } from './frontier-store'

/** The floors and tolerances of an approved plan. `fixedAt` is when it was approved. */
export function frontierRulesFrom(plan: ExperimentPlan, fixedAt: number): FrontierRules {
  const rules = {
    version: 1 as const,
    id: 'rules',
    basis: plan.basis,
    nature: plan.nature,
    origin: plan.origin,
    metrics: plan.metrics
      .filter(({ role }) => role !== 'observed')
      .map(({ definition }) => definition),
    constraints: plan.constraints,
    minimumUnits: plan.minimumEvidence.units,
    uncertainty: 'supported-only' as const
  }
  return { ...rules, id: `rules_${frontierRulesKey(rules).slice(0, 40)}`, fixedAt }
}

/** Call it in the transaction that saves the verdict. A repeat changes nothing. */
export function publishSettled(
  records: EvaluationRecords,
  projectKey: string,
  verdict: EvaluationVerdict,
  rules: FrontierRules,
  now: number
): ReturnType<typeof publishFrontier> {
  return publishFrontier(
    records,
    projectKey,
    {
      rules,
      entries: frontierEntriesFrom(verdict, null),
      baselineDigest: verdict.baseline.configurationDigest
    },
    now
  )
}

/** Where the verdicts of this plan are compared with others. Null when none was published. */
export function frontierIdOf(
  records: EvaluationRecords,
  projectKey: string,
  plan: ExperimentPlan
): string | null {
  const baselineDigest = configurationDigest(plan.baseline.candidate.configuration)
  const key = frontierKey(projectKey, frontierRulesFrom(plan, 0), baselineDigest)
  return records.state(key) && key.stateId
}
