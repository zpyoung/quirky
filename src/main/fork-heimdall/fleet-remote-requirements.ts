import { HEIMDALL_CHANNELS } from '../../shared/fork-heimdall/api'
import { HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import type { WatcherTarget } from '../../shared/fork-heimdall/fleet-types'
import {
  ObjectiveRequirementsResultReaderSchema,
  RequirementRequestResultReaderSchema,
  type ObjectiveRequirementsRequest,
  type ObjectiveRequirementsResult
} from '../../shared/fork-heimdall-objective/requirement-api'
import type {
  RequirementRequest,
  RequirementRequestResult
} from '../../shared/fork-heimdall-objective/requirement-contract'
import {
  HeimdallCommandCapabilityError,
  remoteCommandWasSent,
  type FleetEnvironmentIdentity,
  type FleetEnvironmentTransport
} from './fleet-environment-transport'
import type { RemoteFleetMirrorState } from './fleet-remote-mirror-state'
import { OWNER_UNREACHABLE } from './fleet-remote-operations'

const UNSUPPORTED =
  'The owning runtime does not support requirement tracking. Update the host and try again.'
const UNVERIFIED =
  'Requirement support could not be verified. Refresh the owner state and try again.'
const INDETERMINATE =
  'The connection failed after the proposal was sent. It may or may not be recorded; read the requirements again before retrying.'

/** Null when the owner is known to predate requirement tracking; throws when nobody can tell. */
function supportedOwner(
  environments: FleetEnvironmentTransport,
  mirror: RemoteFleetMirrorState | undefined,
  target: WatcherTarget
): FleetEnvironmentIdentity | null {
  const identity = { id: target.connectionId!, pairingRevision: target.pairingRevision! }
  if (!mirror?.isReadable(identity, environments.availability(identity))) {
    throw new Error(OWNER_UNREACHABLE)
  }
  if (mirror.requirementSupport === 'unknown') {
    throw new Error(UNVERIFIED)
  }
  return mirror.requirementSupport === 'supported' ? identity : null
}

function ownerTarget(target: WatcherTarget): WatcherTarget {
  return { watcherId: target.watcherId, connectionId: null, pairingRevision: null }
}

export async function readRemoteRequirements(
  environments: FleetEnvironmentTransport,
  mirror: RemoteFleetMirrorState | undefined,
  request: ObjectiveRequirementsRequest
): Promise<ObjectiveRequirementsResult> {
  const identity = supportedOwner(environments, mirror, request.target)
  if (!identity) {
    return { status: 'unsupported', references: null }
  }
  const wantsVerification = request.include.includes('verification')
  const verifies = mirror!.requirementVerificationSupport === 'supported'
  const { evidenceId, ...scopeRequest } = request
  const response = await environments.read(identity, HEIMDALL_CHANNELS.objectiveRequirements, {
    ...scopeRequest,
    ...(verifies && evidenceId !== undefined ? { evidenceId } : {}),
    include: request.include.filter((part) => verifies || part !== 'verification'),
    target: ownerTarget(request.target)
  })
  if (response.ok !== true) {
    if (response.error.code === 'method_not_found') {
      return { status: 'unsupported', references: null }
    }
    throw new Error(`The owning runtime refused the requirement read: ${response.error.message}`)
  }
  const result = ObjectiveRequirementsResultReaderSchema.parse(response.result)
  return wantsVerification && !verifies ? { ...result, verification: null } : result
}

export async function proposeRemoteRequirements(
  environments: FleetEnvironmentTransport,
  mirror: RemoteFleetMirrorState | undefined,
  target: WatcherTarget,
  request: RequirementRequest
): Promise<RequirementRequestResult> {
  const unsupported = {
    status: 'refused',
    reason: 'unsupported',
    detail: UNSUPPORTED
  } as const
  const identity = supportedOwner(environments, mirror, target)
  if (!identity) {
    return unsupported
  }
  let response
  try {
    response = await environments.mutate(
      identity,
      HEIMDALL_CHANNELS.proposeObjectiveRequirements,
      { target: ownerTarget(target), request },
      HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY
    )
  } catch (error) {
    if (error instanceof HeimdallCommandCapabilityError) {
      mirror!.requirementSupport = 'unsupported'
      return unsupported
    }
    throw remoteCommandWasSent(error) ? new Error(INDETERMINATE) : error
  }
  if (response.ok !== true) {
    if (response.error.code === 'method_not_found') {
      return unsupported
    }
    throw new Error(`The owning runtime refused the proposal: ${response.error.message}`)
  }
  return RequirementRequestResultReaderSchema.parse(response.result)
}
