import { z } from 'zod'
import { candidateRefSchema, configurationDigest } from '../evidence/evidence-records'
import { evaluationVerdictSchema, type EvaluationVerdict } from '../evidence/evaluation-verdict'
import { PLAN_DOCUMENT, VERDICT_DOCUMENT } from '../experiments/experiment-run'
import { findRecorded } from '../experiments/attempt-recording'
import { recordedArms } from '../experiments/recorded-plan'
import type { EvaluationRecords } from '../records/evaluation-records'
import type { FrontierEntry } from './frontier-records'

const armSchema = z.object({ armId: z.string(), candidate: candidateRefSchema })
const plannedArmsSchema = z.object({
  intendedChange: z.string(),
  baseline: armSchema,
  candidates: z.array(armSchema)
})

export type StoredDocuments = Pick<EvaluationRecords, 'document'>
type StoredNames = Pick<EvaluationRecords, 'document' | 'state'>

export const shortDigest = (digest: string): string => digest.slice(0, 8)

/** Null when it isn't stored here. */
export function verdictOf(
  records: StoredDocuments,
  projectKey: string,
  { evidenceDigest }: Pick<FrontierEntry, 'evidenceDigest'>
): EvaluationVerdict | null {
  return evaluationVerdictSchema
    .nullable()
    .parse(records.document(projectKey, VERDICT_DOCUMENT, evidenceDigest))
}

export function plannedArms(records: StoredDocuments, projectKey: string, planDigest: string) {
  return plannedArmsSchema.nullable().parse(records.document(projectKey, PLAN_DOCUMENT, planDigest))
}

/** A plan holds only IDs. The names that a person chose are in the file that it was made from. */
function chosenNames(records: StoredNames, projectKey: string, experimentId: string) {
  const file = findRecorded({ records, projectKey }, experimentId)?.value.file
  return new Map(file && recordedArms(file).map(({ id, name }) => [id, name]))
}

/**
 * What the newest plan calls each configuration. One without a stored plan goes by its digest, and so
 * does one that shares its name with another, because plans may reuse names.
 */
export function configurationNames(
  records: StoredNames,
  projectKey: string,
  entries: readonly FrontierEntry[]
): (digest: string) => string {
  const names = new Map<string, string>()
  const plans = new Set<string>()
  for (const evidenceDigest of new Set(entries.map((entry) => entry.evidenceDigest))) {
    const verdict = verdictOf(records, projectKey, { evidenceDigest })
    if (!verdict || plans.has(verdict.planDigest)) {
      continue
    }
    plans.add(verdict.planDigest)
    const plan = plannedArms(records, projectKey, verdict.planDigest)
    const chosen = chosenNames(records, projectKey, verdict.experimentId)
    for (const { armId, candidate } of plan ? [plan.baseline, ...plan.candidates] : []) {
      const digest = configurationDigest(candidate.configuration)
      if (!names.has(digest)) {
        names.set(digest, chosen.get(armId) ?? armId)
      }
    }
  }
  const uses = Map.groupBy(names.values(), (name) => name)
  return (digest) => {
    const name = names.get(digest)
    return name === undefined
      ? shortDigest(digest)
      : (uses.get(name)?.length ?? 0) > 1
        ? `${name} (${shortDigest(digest)})`
        : name
  }
}
