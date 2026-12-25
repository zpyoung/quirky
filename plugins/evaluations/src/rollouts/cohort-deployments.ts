import { z } from 'zod'
import {
  cohortKey,
  configurationDigest,
  sha256Schema,
  tokenSchema,
  type ConfigurationRef,
  type TaskCohort
} from '../evidence/evidence-records'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import type { Deployment } from './deployment-record'
import { deploymentKey } from './stored-deployment'

/** Names each candidate, so that a damaged record holds up only those that depend on it. */
const cohortSchema = z.strictObject({
  version: z.literal(1),
  deployments: z.array(z.strictObject({ id: tokenSchema, candidate: sha256Schema }))
})

const indexKey = (cohort: TaskCohort): StateKey => ({
  projectKey: cohort.projectKey,
  kind: 'deployment-cohort',
  stateId: cohortKey(cohort) ?? 'unknown'
})

/** In the order they were opened. Closed ones too: a candidate that did harm gets no second try. */
export function deploymentsOf(
  records: EvaluationRecords,
  cohort: TaskCohort,
  candidate: ConfigurationRef
): StateKey[] {
  const stored = records.state(indexKey(cohort))
  const digest = configurationDigest(candidate)
  return stored === null
    ? []
    : cohortSchema
        .parse(stored.state)
        .deployments.filter((entry) => entry.candidate === digest)
        .map(({ id }) => deploymentKey(cohort.projectKey, id))
}

/** In the transaction that opens the deployment. */
export function listInCohort(
  records: EvaluationRecords,
  { cohort, id, candidate }: Deployment,
  now: number
): void {
  const key = indexKey(cohort)
  const stored = records.state(key)
  const state = {
    version: 1,
    deployments: [
      ...(stored === null ? [] : cohortSchema.parse(stored.state).deployments),
      { id, candidate: configurationDigest(candidate.configuration) }
    ]
  }
  if (stored === null) {
    records.openState(key, { documentDigest: null, state, at: now })
  } else {
    records.saveState(key, stored.revision, { state, isOpen: true, at: now })
  }
}
