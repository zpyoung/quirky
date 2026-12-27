/** What Observe may keep: sanitized trajectory facts for one project and agent on this host. */

/** Raise it when a policy change needs new consent. A grant made under another version is off. */
export const TRACE_POLICY_VERSION = 1

export const TRACE_OBSERVATION_RUNTIME_CAPABILITY = 'trace-observation.v1' as const

const MIB = 1024 * 1024

export const TRACE_LIMITS = {
  maxAgeDays: { minimum: 1, default: 14, maximum: 90 },
  maxBytes: { minimum: MIB, default: 32 * MIB, maximum: 512 * MIB }
} as const

export type TraceHolding = 'queue' | 'traces' | 'index' | 'findings' | 'cache'

export type TraceStoreFailure = 'offline' | 'timeout' | 'failed'

export type TraceExportFailure = TraceStoreFailure | 'busy'

export type TraceDeletionStore = {
  id: string
  /** Null when the store is not connected now, so what it holds is unknown. */
  holds: TraceHolding[] | null
  /** Set when the store confirmed that its copy is gone. */
  acknowledgedAt: string | null
  attempts: number
  lastFailure: TraceStoreFailure | null
  /** Its rows are gone and unreadable through it, but its files still have the bytes. */
  keepsDeletedBytes?: true
}

/** One store's copy. Events are counted once this host kept them, and again once the store has them. */
export type TraceExport = {
  store: string
  /** Kept here and still to be sent. */
  waiting: number
  delivered: number
  /** Spans that the store would not take. They are not sent again. */
  refused: number
  /** Events that left this host's history, or whose collection ended, before the store had them. */
  unsent: number
  lastFailure: TraceExportFailure | null
  retryAt: string | null
}

export type TraceDeletion = {
  id: string
  status: 'pending' | 'complete'
  requestedAt: string
  stores: TraceDeletionStore[]
}

export type TraceObservationScope = {
  /** `project:<id>` or `folder:<id>`, the keys plugin grants use. */
  project: string
  agent: string
  state: 'observing' | 'stopped' | 'needs-consent'
  policyVersion: number
  /** Null means every workspace in the project. */
  workspaces: string[] | null
  /** Git branches. Null means every branch, and workspaces without one. */
  branches: string[] | null
  /** Workspaces kept out whatever else is allowed, such as evaluation holdouts. */
  holdouts: string[]
  /** Stores that may receive sanitized events. */
  exportTo: string[]
  limits: { maxAgeDays: number; maxBytes: number }
  collections: { id: string; openedAt: string; closedAt: string | null }[]
  /** Null when the trace storage can't be read, which is not the same as empty. */
  stored: { events: number; bytes: number } | null
  /** Deliveries not kept, events past the limits and holes in what the agent sent. An older host
   *  says nothing about them. */
  lost?: { refused: number; removed: number; missing: number } | null
  /** Absent from an older host. */
  exports?: TraceExport[]
  deletions: TraceDeletion[]
}

export type TraceObservationStatus = { scopes: TraceObservationScope[] }

/**
 * The person's explicit pin/deny attestation for one collection (and optionally one chat),
 * as stored output fingerprints. A row exists only when the person recorded one: its
 * absence is unknown evidence, never an empty set. `branch` is the fingerprinted branch
 * handle exactly as events carry it; plain names are fingerprinted once at recording.
 * A cleared control stays as a tombstone (`active: false`) so its revision can never be
 * replayed: advice resting on it is unknown again, but stale writers still conflict.
 */
export type TraceRetentionControlStanding = {
  revision: number
  /** When the attestation was recorded, ms epoch. */
  asOfMs: number
  active: boolean
  branch: string
  /** The fingerprinted chat handle, or null for the whole collection. */
  session: string | null
  pinnedOutputs: string[]
  deniedOutputs: string[]
} | null

export type TraceObservationRefusal =
  | 'not_enabled'
  | 'session_unproven'
  | 'scope_unresolved'
  | 'cross_project'
  | 'workspace_out_of_scope'
  | 'branch_out_of_scope'
  | 'held_out'
  | 'collection_closed'
  | 'version_unsupported'
  | 'project_not_found'
  | 'workspace_not_found'
  | 'store_not_found'
  | 'storage_unavailable'

/** One per event, in order. */
export type TraceReceipt = {
  status: 'accepted' | 'revised' | 'duplicate' | 'superseded' | 'skipped' | 'rejected' | 'dropped'
  reason:
    | 'unsupported_version'
    | 'malformed_event'
    | 'revision_conflict'
    | 'scope_mismatch'
    /** Erased or expired before. It can't come back. */
    | 'erased'
    /** It happened before this collection opened. */
    | 'before_consent'
    /** Nothing shows that it happened while this collection was open. */
    | 'time_unproven'
    | null
}
