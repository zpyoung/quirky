import {
  HEIMDALL_OBJECTIVE_FLOW_QUERIES_RUNTIME_CAPABILITY,
  HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY,
  HEIMDALL_OBJECTIVE_RUNTIME_DEPENDENCIES_RUNTIME_CAPABILITY,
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

const OPT_IN_CAPABILITIES = {
  requirements: HEIMDALL_OBJECTIVE_REQUIREMENTS_RUNTIME_CAPABILITY,
  runtimeDependencies: HEIMDALL_OBJECTIVE_RUNTIME_DEPENDENCIES_RUNTIME_CAPABILITY,
  flowQueries: HEIMDALL_OBJECTIVE_FLOW_QUERIES_RUNTIME_CAPABILITY
} as const
type OptInField = keyof typeof OPT_IN_CAPABILITIES
const OPT_IN_FIELDS: readonly OptInField[] = ['requirements', 'runtimeDependencies', 'flowQueries']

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

/** Objective opt-ins this reader cannot decode, which its strict payload schema would reject. */
function undecodedOptIns(context: HeimdallWireProjectionContext): OptInField[] {
  const { clientKind, clientCapabilities } = context
  return clientKind === undefined
    ? []
    : OPT_IN_FIELDS.filter(
        (field) => clientCapabilities?.includes(OPT_IN_CAPABILITIES[field]) !== true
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

function degradeParallelFleetEntry(entry: WatcherFleetEntry): WatcherFleetEntry {
  const listEntry = degradeParallelListEntry(entry.entry)
  if (entry.parallel === undefined) {
    return listEntry === entry.entry ? entry : { ...entry, entry: listEntry }
  }
  const { parallel: _parallel, ...legacyEntry } = entry
  return listEntry === entry.entry ? legacyEntry : { ...legacyEntry, entry: listEntry }
}

/** An older reader parses the payload strictly; the owning host still enforces what it hides. */
function hideOptInsInListEntry(
  entry: WatcherListEntry,
  hidden: readonly OptInField[]
): WatcherListEntry {
  const { enrollment } = entry
  const { kindPayload } = enrollment
  if (
    enrollment.kind !== 'objective' ||
    typeof kindPayload !== 'object' ||
    kindPayload === null ||
    !hidden.some((field) => field in kindPayload)
  ) {
    return entry
  }
  const legacyPayload = Object.fromEntries(
    Object.entries(kindPayload).filter(([key]) => !hidden.some((field) => field === key))
  )
  return { ...entry, enrollment: { ...enrollment, kindPayload: legacyPayload } }
}

function hideOptInsInFleetEntry(
  entry: WatcherFleetEntry,
  hidden: readonly OptInField[]
): WatcherFleetEntry {
  const listEntry = hideOptInsInListEntry(entry.entry, hidden)
  return listEntry === entry.entry ? entry : { ...entry, entry: listEntry }
}

/** Keeps the durable state but hides park reasons an older reader's union cannot decode. */
export function projectWatcherListEntryForClient(
  entry: WatcherListEntry,
  context: HeimdallWireProjectionContext
): WatcherListEntry {
  const typed = negotiatedTypedParkReason(context) ? entry : degradeListEntry(entry)
  const projected = hideOptInsInListEntry(typed, undecodedOptIns(context))
  return negotiatedParallelExecution(context) ? projected : degradeParallelListEntry(projected)
}

export function projectHeimdallFleetSnapshotForClient(
  snapshot: HeimdallFleetSnapshot,
  context: HeimdallWireProjectionContext
): HeimdallFleetSnapshot {
  const typedParkReason = negotiatedTypedParkReason(context)
  const parallelExecution = negotiatedParallelExecution(context)
  const hidden = undecodedOptIns(context)
  if (typedParkReason && parallelExecution && hidden.length === 0) {
    return snapshot
  }
  const entries = snapshot.entries.map((entry) => {
    const typed = typedParkReason ? entry : degradeFleetEntry(entry)
    const projected = hideOptInsInFleetEntry(typed, hidden)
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
  const projected = hideOptInsInFleetEntry(typed, undecodedOptIns(context))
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

/** Hides every optional detail field the reader has not said it can decode. */
export function projectObjectiveDetailForClient(
  detail: ObjectiveDetail,
  context: HeimdallWireProjectionContext
): ObjectiveDetail {
  const projected = projectObjectiveDetailParallelForClient(detail, context)
  const hidden = undecodedOptIns(context)
  if (hidden.length === 0) {
    return projected
  }
  const { requirements, ...detailWithoutRequirements } = projected
  const { requirements: optIn, runtimeDependencies, ...contract } = projected.contract
  const showRequirements = !hidden.includes('requirements')
  return {
    ...detailWithoutRequirements,
    ...(showRequirements && requirements ? { requirements } : {}),
    contract: {
      ...contract,
      ...(showRequirements && optIn ? { requirements: optIn } : {}),
      ...(!hidden.includes('runtimeDependencies') && runtimeDependencies
        ? { runtimeDependencies }
        : {})
    }
  }
}

export function projectObjectiveDetailParallelForClient(
  source: ObjectiveDetail,
  context: HeimdallWireProjectionContext
): ObjectiveDetail {
  const { flowQueries, ...olderContract } = source.contract
  const detail =
    flowQueries === undefined || !undecodedOptIns(context).includes('flowQueries')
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
