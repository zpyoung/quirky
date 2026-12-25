import { HEIMDALL_CHANNELS } from '../../../../../shared/fork-heimdall/api'
import type { WatcherTarget } from '../../../../../shared/fork-heimdall/fleet-types'
import type { WatcherEnrollment } from '../../../../../shared/fork-heimdall/watcher-types'
import {
  ObjectiveEnrollmentPayloadSchema,
  type ObjectiveEnrollmentPayload
} from '../../../../../shared/fork-heimdall-objective/contract-types'
import { activeObjectiveRevision } from '../../../../../shared/fork-heimdall-objective/decision-context'
import {
  ObjectiveRequirementProposalRequestSchema,
  ObjectiveRequirementsRequestSchema,
  type ObjectiveRequirementsRequest,
  type ObjectiveRequirementsResult
} from '../../../../../shared/fork-heimdall-objective/requirement-api'
import type {
  RequirementRequest,
  RequirementRequestResult
} from '../../../../../shared/fork-heimdall-objective/requirement-contract'
import type { RequirementEvidenceView } from '../../../../../shared/fork-heimdall-objective/requirement-evidence'
import type { RequirementReferences } from '../../../../../shared/fork-heimdall-objective/requirement-references'
import { projectRequirementEvidence } from '../../../../fork-heimdall-objective/requirement-evidence-projection'
import { assessRequirementVerification } from '../../../../fork-heimdall-objective/requirement-verification-assessment'
import { resolveObjectiveWorkspaceTarget } from '../../../../fork-heimdall-objective/workspace-target'
import {
  heimdallMailboxAddressForRun,
  notifyHeimdallMailboxArrival
} from '../../../../fork-heimdall/mailbox-wake-registry'
import type { QuirkyRuntimeService } from '../../../../runtime/quirky-runtime'
import { defineMethod } from '../../core'
import { requireHeimdallKernel, requireHeimdallTransport } from '../fork-heimdall/kernel-binding'
import { requireHeimdallObjectiveStore } from './objective-binding'

function servedHere(target: WatcherTarget, clientKind: string | undefined): boolean {
  if (clientKind === 'runtime' && target.connectionId !== null) {
    throw new Error('A remote runtime can only serve locally owned Heimdall objectives')
  }
  return target.connectionId === null
}

async function localObjective(runtime: QuirkyRuntimeService, watcherId: string) {
  const { watcher } = await requireHeimdallKernel(runtime).detail({
    watcherId,
    connectionId: null,
    pairingRevision: null
  })
  const { enrollment } = watcher.entry
  if (enrollment.kind !== 'objective') {
    throw new Error('Requested Heimdall watcher is not an objective')
  }
  return {
    enrollment,
    contract: ObjectiveEnrollmentPayloadSchema.parse(enrollment.kindPayload),
    requirements: requireHeimdallObjectiveStore(runtime).requirements
  }
}

async function readLocalRequirements(
  runtime: QuirkyRuntimeService,
  { target, filter, include, evidenceId }: ObjectiveRequirementsRequest
): Promise<ObjectiveRequirementsResult> {
  const { enrollment, contract, requirements } = await localObjective(runtime, target.watcherId)
  const status = requirements.state(target.watcherId, contract)?.status ?? 'not-tracked'
  const references =
    status === 'approved'
      ? requirements.references(
          target.watcherId,
          {
            intent: include.includes('intent'),
            sources: include.includes('source') ? 'all' : []
          },
          filter
        )
      : null
  return {
    status,
    references,
    ...(include.includes('verification')
      ? {
          verification: references?.current
            ? await readLocalVerification(runtime, enrollment, contract, references, evidenceId)
            : null
        }
      : {})
  }
}

/** Compares with the workspace now, so an old pass never reads as current. Writes nothing. */
async function readLocalVerification(
  runtime: QuirkyRuntimeService,
  enrollment: WatcherEnrollment,
  contract: ObjectiveEnrollmentPayload,
  references: RequirementReferences,
  evidenceId: string | undefined
): Promise<RequirementEvidenceView | null> {
  const objectiveStore = requireHeimdallObjectiveStore(runtime)
  const state = await assessRequirementVerification({
    objectiveStore,
    enrollment,
    contract,
    target: await resolveObjectiveWorkspaceTarget(runtime, enrollment).catch(() => null),
    planRevisionId:
      activeObjectiveRevision({ plan: objectiveStore.project(enrollment.watcherId) })?.id ?? null,
    atMs: Date.now()
  })
  return state
    ? projectRequirementEvidence(
        state,
        objectiveStore.requirementVerification.verdicts(enrollment.watcherId),
        new Set(
          references.entries.filter((entry) => entry.state === 'approved').map(({ id }) => id)
        ),
        evidenceId
      )
    : null
}

async function proposeLocalRequirements(
  runtime: QuirkyRuntimeService,
  watcherId: string,
  request: RequirementRequest
): Promise<RequirementRequestResult> {
  const { enrollment, contract, requirements } = await localObjective(runtime, watcherId)
  if (enrollment.terminalAtMs !== null) {
    return {
      status: 'refused',
      reason: 'watcher-ended',
      detail: 'This objective has ended, so nobody would be asked to approve the change'
    }
  }
  const result = requirements.request(watcherId, contract, request)
  if (result.status !== 'refused' && enrollment.orchestrationRunId) {
    notifyHeimdallMailboxArrival(heimdallMailboxAddressForRun(enrollment.orchestrationRunId))
  }
  return result
}

export const OBJECTIVE_REQUIREMENT_METHODS = [
  defineMethod({
    name: HEIMDALL_CHANNELS.objectiveRequirements,
    permission: 'workspace',
    params: ObjectiveRequirementsRequestSchema,
    handler: (request, { runtime, clientKind }) =>
      servedHere(request.target, clientKind)
        ? readLocalRequirements(runtime, request)
        : requireHeimdallTransport(runtime).remoteRequirements(request)
  }),
  // proposing changes nothing that was approved; only `heimdall approve` can do that
  defineMethod({
    name: HEIMDALL_CHANNELS.proposeObjectiveRequirements,
    permission: 'workspace',
    params: ObjectiveRequirementProposalRequestSchema,
    handler: ({ target, request }, { runtime, clientKind }) =>
      servedHere(target, clientKind)
        ? proposeLocalRequirements(runtime, target.watcherId, request)
        : requireHeimdallTransport(runtime).proposeRemoteRequirements(target, request)
  })
]
