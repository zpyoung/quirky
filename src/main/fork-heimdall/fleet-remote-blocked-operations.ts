import { HEIMDALL_CHANNELS } from '../../shared/fork-heimdall/api'
import type {
  BlockedOperation,
  BlockedOperationCommand,
  BlockedOperationOutcome,
  BlockedOperationRefusal
} from '../../shared/fork-heimdall/blocked-operation'
import { HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY } from '../../shared/fork-heimdall/capability'
import type { WatcherTarget } from '../../shared/fork-heimdall/fleet-types'
import {
  BlockedOperationOutcomeReaderSchema,
  BlockedOperationsResultReaderSchema
} from '../../shared/fork-heimdall/remote-reader-schemas'
import {
  HeimdallCommandCapabilityError,
  HeimdallEnvironmentUnavailableError,
  remoteCommandWasSent,
  type FleetEnvironmentIdentity,
  type FleetEnvironmentTransport
} from './fleet-environment-transport'
import type { RemoteFleetMirrorState } from './fleet-remote-mirror-state'
import { OWNER_UNREACHABLE } from './fleet-remote-operations'

const UNSUPPORTED =
  'The owning runtime does not support guarded blocked-operation answers. Update the host and try again.'
const UNVERIFIED =
  'Blocked-operation support could not be verified. Refresh the owner state and try again.'
const INDETERMINATE =
  'The connection failed after the answer was sent. It may or may not have taken effect; read the operation again before retrying.'

function readableIdentity(
  environments: FleetEnvironmentTransport,
  mirror: RemoteFleetMirrorState | undefined,
  target: WatcherTarget
): FleetEnvironmentIdentity | null {
  const identity = { id: target.connectionId!, pairingRevision: target.pairingRevision! }
  return mirror?.isReadable(identity, environments.availability(identity)) ? identity : null
}

function localTarget(target: WatcherTarget): WatcherTarget {
  return { watcherId: target.watcherId, connectionId: null, pairingRevision: null }
}

/** Null only when the owner is positively known to predate the contract, never on a failed read. */
export async function readRemoteBlockedOperations(
  environments: FleetEnvironmentTransport,
  mirror: RemoteFleetMirrorState | undefined,
  target: WatcherTarget
): Promise<BlockedOperation[] | null> {
  const identity = readableIdentity(environments, mirror, target)
  if (!identity) {
    throw new Error(OWNER_UNREACHABLE)
  }
  if (mirror!.blockedOperationSupport !== 'supported') {
    if (mirror!.blockedOperationSupport === 'unsupported') {
      return null
    }
    throw new Error(UNVERIFIED)
  }
  const response = await environments.read(
    identity,
    HEIMDALL_CHANNELS.blockedOperations,
    localTarget(target)
  )
  if (response.ok !== true) {
    if (response.error.code === 'method_not_found') {
      return null
    }
    throw new Error('The owning runtime refused the blocked-operation read.')
  }
  return BlockedOperationsResultReaderSchema.parse(response.result).operations
}

function refused(reason: BlockedOperationRefusal, detail: string): BlockedOperationOutcome {
  return { status: 'refused', reason, detail }
}

export async function answerRemoteBlockedOperation(
  environments: FleetEnvironmentTransport,
  mirror: RemoteFleetMirrorState | undefined,
  target: WatcherTarget,
  command: BlockedOperationCommand
): Promise<BlockedOperationOutcome> {
  const identity = readableIdentity(environments, mirror, target)
  if (!identity) {
    return refused('owner-unreachable', OWNER_UNREACHABLE)
  }
  if (mirror!.blockedOperationSupport !== 'supported') {
    return refused(
      'unsupported-capability',
      mirror!.blockedOperationSupport === 'unsupported' ? UNSUPPORTED : UNVERIFIED
    )
  }
  try {
    const response = await environments.mutate(
      identity,
      HEIMDALL_CHANNELS.answerBlockedOperation,
      { target: localTarget(target), command },
      HEIMDALL_BLOCKED_OPERATION_RUNTIME_CAPABILITY
    )
    if (response.ok !== true) {
      return response.error.code === 'method_not_found'
        ? refused('unsupported-capability', UNSUPPORTED)
        : { status: 'indeterminate', detail: INDETERMINATE }
    }
    const parsed = BlockedOperationOutcomeReaderSchema.safeParse(response.result)
    return parsed.success ? parsed.data : { status: 'indeterminate', detail: INDETERMINATE }
  } catch (error) {
    if (error instanceof HeimdallCommandCapabilityError) {
      mirror!.blockedOperationSupport = 'unsupported'
      return refused('unsupported-capability', UNSUPPORTED)
    }
    if (error instanceof HeimdallEnvironmentUnavailableError) {
      return refused('owner-unreachable', error.message)
    }
    return remoteCommandWasSent(error)
      ? { status: 'indeterminate', detail: INDETERMINATE }
      : refused('owner-unreachable', OWNER_UNREACHABLE)
  }
}
