import {
  HEIMDALL_PARALLEL_EXECUTION_RUNTIME_CAPABILITY,
  HEIMDALL_WATCHER_PARK_REASON_V2_RUNTIME_CAPABILITY
} from '../../../../../shared/fork-heimdall/capability'
import type {
  HeimdallFleetSnapshot,
  WatcherDetail,
  WatcherFleetEntry
} from '../../../../../shared/fork-heimdall/fleet-types'
import { ObjectiveEnrollmentPayloadSchema } from '../../../../../shared/fork-heimdall-objective/contract-types'
import type { ObjectiveDetail } from '../../../../../shared/fork-heimdall-objective/detail-types'
import type {
  WatcherListEntry,
  WatcherParkReason,
  WatcherStatus
} from '../../../../../shared/fork-heimdall/watcher-types'
import type { RpcContext } from '../../core'
import { readsFlowQueries, withoutFlowQueries } from './objective-flow-queries-wire'

type HeimdallWireProjectionContext = Pick<RpcContext, 'clientKind' | 'clientCapabilities'>

/**
 * The park-reason kinds that predate `heimdall.watcher-park-reason.v2`, and so are the only ones an
 * un-negotiated reader can parse. Listing the supported kinds rather than the unsupported ones keeps
 * a newly added kind degraded by default: a reader compiled before it exists rejects the whole
 * containing payload on an unknown discriminant, and an allowlist of what to strip would let that
 * kind leak the moment someone forgets to extend it.
 */
const READER_SUPPORTED_PARK_REASON_KINDS = new Set<WatcherParkReason['kind']>([
  'budget',
  'stop-predicate',
  'worker-question',
  'coordinator-seat-lost'
])

function negotiatedTypedParkReason(context: HeimdallWireProjectionContext): boolean {
  return (
    context.clientKind === undefined ||
    context.clientCapabilities?.includes(HEIMDALL_WATCHER_PARK_REASON_V2_RUNTIME_CAPABILITY) ===
      true
  )
}

function negotiatedParallelExecution(context: HeimdallWireProjectionContext): boolean {
  return (
    context.clientKind === undefined ||
    context.clientCapabilities?.includes(HEIMDALL_PARALLEL_EXECUTION_RUNTIME_CAPABILITY) === true
  )
}

function degradeStatus(status: WatcherStatus): WatcherStatus {
  if (!status.parkReason || READER_SUPPORTED_PARK_REASON_KINDS.has(status.parkReason.kind)) {
    return status
  }
  return { ...status, parkReason: null }
}

function degradeListEntry(entry: WatcherListEntry): WatcherListEntry {
  const status = degradeStatus(entry.status)
  return status === entry.status ? entry : { ...entry, status }
}

function degradeFleetEntry(entry: WatcherFleetEntry): WatcherFleetEntry {
  const listEntry = degradeListEntry(entry.entry)
  return listEntry === entry.entry ? entry : { ...entry, entry: listEntry }
}

function degradeParallelListEntry(entry: WatcherListEntry): WatcherListEntry {
  const { enrollment } = entry
  if (enrollment.kind !== 'objective') {
    return entry
  }
  const parsed = ObjectiveEnrollmentPayloadSchema.safeParse(enrollment.kindPayload)
  if (
    !parsed.success ||
    (parsed.data.lanesEnabled === undefined && parsed.data.gates === undefined)
  ) {
    return entry
  }
  const { lanesEnabled: _lanesEnabled, gates: _gates, ...kindPayload } = parsed.data
  return { ...entry, enrollment: { ...enrollment, kindPayload } }
}

function withoutFleetFlowQueries(entry: WatcherFleetEntry): WatcherFleetEntry {
  const listEntry = withoutFlowQueries(entry.entry)
  return listEntry === entry.entry ? entry : { ...entry, entry: listEntry }
}

function degradeParallelFleetEntry(entry: WatcherFleetEntry): WatcherFleetEntry {
  const listEntry = degradeParallelListEntry(entry.entry)
  if (entry.parallel === undefined) {
    return listEntry === entry.entry ? entry : { ...entry, entry: listEntry }
  }
  const { parallel: _parallel, ...legacyEntry } = entry
  return listEntry === entry.entry ? legacyEntry : { ...legacyEntry, entry: listEntry }
}

/** Keeps the durable state but hides park reasons an older reader's union cannot decode. */
export function projectWatcherListEntryForClient(
  entry: WatcherListEntry,
  context: HeimdallWireProjectionContext
): WatcherListEntry {
  const projected = negotiatedTypedParkReason(context) ? entry : degradeListEntry(entry)
  const readable = readsFlowQueries(context) ? projected : withoutFlowQueries(projected)
  return negotiatedParallelExecution(context) ? readable : degradeParallelListEntry(readable)
}

export function projectHeimdallFleetSnapshotForClient(
  snapshot: HeimdallFleetSnapshot,
  context: HeimdallWireProjectionContext
): HeimdallFleetSnapshot {
  const typedParkReason = negotiatedTypedParkReason(context)
  const parallelExecution = negotiatedParallelExecution(context)
  const flowQueries = readsFlowQueries(context)
  if (typedParkReason && parallelExecution && flowQueries) {
    return snapshot
  }
  const entries = snapshot.entries.map((entry) => {
    const typed = typedParkReason ? entry : degradeFleetEntry(entry)
    const projected = flowQueries ? typed : withoutFleetFlowQueries(typed)
    return parallelExecution ? projected : degradeParallelFleetEntry(projected)
  })
  return entries.some((entry, index) => entry !== snapshot.entries[index])
    ? { ...snapshot, entries }
    : snapshot
}

export function projectHeimdallDetailParkReasonForClient(
  detail: WatcherDetail,
  context: HeimdallWireProjectionContext
): WatcherDetail {
  const typed = negotiatedTypedParkReason(context)
    ? detail.watcher
    : degradeFleetEntry(detail.watcher)
  const projected = readsFlowQueries(context) ? typed : withoutFleetFlowQueries(typed)
  const watcher = negotiatedParallelExecution(context)
    ? projected
    : degradeParallelFleetEntry(projected)
  return watcher === detail.watcher ? detail : { ...detail, watcher }
}

function degradeObjectiveDetailNode(
  node: ObjectiveDetail['nodes'][number]
): ObjectiveDetail['nodes'][number] {
  if (
    node.laneTaskKeys === undefined &&
    node.territory === undefined &&
    node.overrunPaths === undefined
  ) {
    return node
  }
  const {
    laneTaskKeys: _laneTaskKeys,
    territory: _territory,
    overrunPaths: _overrunPaths,
    ...legacyNode
  } = node
  return legacyNode
}

export function projectObjectiveDetailParallelForClient(
  source: ObjectiveDetail,
  context: HeimdallWireProjectionContext
): ObjectiveDetail {
  const { flowQueries, ...olderContract } = source.contract
  const detail =
    flowQueries === undefined || readsFlowQueries(context)
      ? source
      : { ...source, contract: olderContract }
  if (negotiatedParallelExecution(context)) {
    return detail
  }
  const { lanesEnabled: _lanesEnabled, gates: _gates, ...contract } = detail.contract
  const nodes = detail.nodes.map(degradeObjectiveDetailNode)
  const {
    parallel: _parallel,
    planLint: _planLint,
    assumptions: _assumptions,
    planReviews: _planReviews,
    pendingPatch: _pendingPatch,
    gates: _detailGates,
    noGateDeclared: _noGateDeclared,
    ...legacyDetail
  } = detail
  return { ...legacyDetail, contract, nodes }
}
