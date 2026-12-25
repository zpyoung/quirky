import { z } from 'zod'
import type { EvaluationRecords, StateKey } from '../records/evaluation-records'
import { deploymentDigest } from './deployment-record'
import { deploymentStateSchema, type DeploymentState } from './deployment-state'
import { shadowLedgerSchema, type ShadowLedger } from './shadow-ledger'

export const DEPLOYMENT = 'deployment'

const deploymentRecordSchema = z.strictObject({
  version: z.literal(1),
  lifecycle: deploymentStateSchema,
  shadow: shadowLedgerSchema
})

export type StoredDeployment = {
  revision: number
  isOpen: boolean
  lifecycle: DeploymentState
  shadow: ShadowLedger
}

export const deploymentKey = (projectKey: string, stateId: string): StateKey => ({
  projectKey,
  kind: DEPLOYMENT,
  stateId
})

/** Null when it is damaged. Throws when it is missing. */
export function readableDeployment(
  records: EvaluationRecords,
  key: StateKey
): StoredDeployment | null {
  const stored = records.state(key)
  if (stored === null) {
    throw new Error('deployment_unknown')
  }
  const { success, data } = deploymentRecordSchema.safeParse(stored.state)
  if (!success || deploymentDigest(data.lifecycle.deployment) !== stored.documentDigest) {
    return null
  }
  const { lifecycle, shadow } = data
  return { revision: stored.revision, isOpen: stored.isOpen, lifecycle, shadow }
}

/** Throws when it is missing or damaged. */
export function readDeployment(records: EvaluationRecords, key: StateKey): StoredDeployment {
  const stored = readableDeployment(records, key)
  if (stored === null) {
    throw new Error('deployment_unreadable')
  }
  return stored
}

export function recordOf({ lifecycle, shadow }: Pick<StoredDeployment, 'lifecycle' | 'shadow'>) {
  return { version: 1, lifecycle, shadow }
}
