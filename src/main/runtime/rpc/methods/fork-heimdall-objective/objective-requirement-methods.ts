import { HEIMDALL_CHANNELS } from '../../../../../shared/fork-heimdall/api'
import type { WatcherTarget } from '../../../../../shared/fork-heimdall/fleet-types'
import { ObjectiveEnrollmentPayloadSchema } from '../../../../../shared/fork-heimdall-objective/contract-types'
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
import {
  judgeLiveRequirements,
  objectiveTreeReads
} from '../../../../fork-heimdall-objective/live-requirement-verification'
import { projectRequirementEvidence } from '../../../../fork-heimdall-objective/requirement-evidence-projection'
import type { RequirementFiles } from '../../../../fork-heimdall-objective/requirement-files'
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
    objectiveStore: requireHeimdallObjectiveStore(runtime)
  }
}

type LocalObjective = Awaited<ReturnType<typeof localObjective>>

/** Reads the files before everything they are judged by, so nothing that lands meanwhile is missed. */
async function readLocalRequirements(
  runtime: QuirkyRuntimeService,
  request: ObjectiveRequirementsRequest
): Promise<ObjectiveRequirementsResult> {
  const { watcherId } = request.target
  const wantsVerification = request.include.includes('verification')
  let objective = await localObjective(runtime, watcherId)
  let files: RequirementFiles | null = null
  const { enrollment, objectiveStore } = objective
  if (
    wantsVerification &&
    approvedReferences(objective, request).references?.current &&
    objectiveStore.requirementVerification.hasVerdicts(watcherId)
  ) {
    files = await objectiveTreeReads(objectiveStore).read(watcherId, () =>
      resolveObjectiveWorkspaceTarget(runtime, enrollment)
    )
    objective = await localObjective(runtime, watcherId)
  }
  const { status, references } = approvedReferences(objective, request)
  return {
    status,
    references,
    ...(wantsVerification
      ? {
          verification: references?.current
            ? localVerification(objective, references, files, request.evidenceId)
            : null
        }
      : {})
  }
}

function approvedReferences(
  { enrollment, contract, objectiveStore: { requirements } }: LocalObjective,
  { filter, include }: ObjectiveRequirementsRequest
): Pick<ObjectiveRequirementsResult, 'status' | 'references'> {
  const status = requirements.state(enrollment.watcherId, contract)?.status ?? 'not-tracked'
  return {
    status,
    references:
      status === 'approved'
        ? requirements.references(
            enrollment.watcherId,
            {
              intent: include.includes('intent'),
              sources: include.includes('source') ? 'all' : []
            },
            filter
          )
        : null
  }
}

/** Compares with the workspace now, so an old pass never reads as current. Writes nothing. */
function localVerification(
  objective: LocalObjective,
  references: RequirementReferences,
  files: RequirementFiles | null,
  evidenceId: string | undefined
): RequirementEvidenceView | null {
  const judged = judgeLiveRequirements({ ...objective, files })
  return judged
    ? projectRequirementEvidence(
        judged.state,
        judged.records,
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
  const { enrollment, contract, objectiveStore } = await localObjective(runtime, watcherId)
  if (enrollment.terminalAtMs !== null) {
    return {
      status: 'refused',
      reason: 'watcher-ended',
      detail: 'This objective has ended, so nobody would be asked to approve the change'
    }
  }
  const result = objectiveStore.requirements.request(watcherId, contract, request)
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
