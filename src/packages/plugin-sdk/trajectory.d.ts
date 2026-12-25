import type { CheckStatus } from './check-results.js'

export const TRAJECTORY_VERSION: 1
export const TRAJECTORY_RECOVERY_VERSION: 1
export const TRAJECTORY_CONTEXT_VERSION: 1
/** Most events one `accept` call takes, and most events one history page holds. */
export const TRAJECTORY_BATCH_LIMIT: 256
/** Most entries in any list an event carries. */
export const TRAJECTORY_REFERENCE_LIMIT: 16
/** What this SDK version reads. */
export const TRAJECTORY_CAPABILITIES: TrajectoryCapabilities

/** An explicit unknown with a reason code. Never read it as zero, none or success. */
export type TrajectoryUnknown = { unknown: string }
export type Known<T> = T | TrajectoryUnknown

export function isTrajectoryUnknown(value: unknown): value is TrajectoryUnknown

/** Whether a value is short enough and has no spaces or slashes. It can't tell a secret from an ID. */
export function isTrajectoryIdentifier(value: unknown): value is string

/** An opaque reference to a retained body its owner may refuse to show. */
export type TrajectoryReference = { id: string; digest: string | null }

export type TrajectoryAttemptReference = {
  host: string
  session: string
  run: string
  attempt: string
}

export type TrajectoryScope = {
  /** Project key or fingerprint, for a Git repository or a folder. Never a path. */
  project: string
  /** Execution host that owns the run. */
  host: string
  objectiveRevision: Known<string | null>
  session: string
  run: string
  /** Unique within the run. A resume keeps it; a fork, reset, retry or child starts another. */
  attempt: string
  /** Conversation branch, not a Git branch. */
  branch: Known<string | null>
  turn: Known<string | null>
}

export type TrajectorySource = {
  id: string
  /** Changes whenever `sequence` starts again. */
  epoch: string
  /** Counts what this source sent, from 1 with no holes, so a hole is a lost delivery. */
  sequence: Known<number>
}

/** `interruption` is an end the host proved; an end nobody proved is unknown. */
export type TrajectoryOutcome =
  | 'success'
  | 'failure'
  | 'cancellation'
  | 'timeout'
  | 'interruption'
  | 'superseded'

export type TrajectoryModel = { provider: Known<string>; id: string }

/** Evidence about recovery. It never says whether an operation may be retried. */
export type TrajectoryRecovery = {
  version: 1
  /** The same on every execution, wake and replay of one effect. */
  operation?: string
  owner?: { task: string; holder: Known<string | null>; generation: Known<number> }
  checkpoint?: TrajectoryReference
  /** The same ID on every delivery of one signal. */
  signal?: { id: string; kind: string }
  interruption?: { cause: string; effect: Known<'applied' | 'not-applied'> }
  /** Withdraws earlier endings of the same call or child, by event ID. */
  reconciliation?: { supersedes: string[]; receipt: Known<TrajectoryReference | null> }
  /** Present when a recorded result was handed back and nothing ran again. */
  replay?: { of: Known<string> }
}

export type TrajectoryContextPart = 'tools' | 'system' | 'pins' | 'compaction' | 'conversation'

export type TrajectoryContextSegment = {
  part: TrajectoryContextPart
  /** Keyed. For `conversation`, of all its messages in order. */
  fingerprint: string
  /** Equal when only the order of the tools, or only dates and times in the system text, changed. */
  loose?: string
  characters: Known<number>
}

/** What stood in a model's context, as keyed fingerprints and sizes. Never text. */
export type TrajectoryContext = {
  version: 1
  /** On `usage` only: the request that was sent. */
  request?: {
    /** In the order the provider reads them. A part the request didn't have is left out. */
    segments: TrajectoryContextSegment[]
    messages: Known<number>
    /** How much of the conversation is what an earlier request sent. `with` is the fingerprint of
     *  that request's `conversation`. */
    shared: Known<{ with: string; messages: Known<number>; characters: Known<number> }>
    /** Tool outputs that this request was the first to shorten or leave out. */
    evicted: string[]
  }
  /** On an ended `tool` only: file content that the call put into the context. */
  result?: {
    /** `recall` brought back an output that had been shortened or left out. */
    kind: 'read' | 'recall'
    /** Names this output. `evicted` and a recall of it use the same name. */
    output: Known<string>
    /** The file and the lines asked for. */
    source: Known<string>
    /** The text that came back. */
    revision: Known<string>
    characters: Known<number>
  }
}

export type TrajectoryEnvelope = {
  version: 1
  /** Unique within the project and host, and the same on every delivery of one fact. */
  id: string
  /** Rises when the producer refines this fact, as streaming does. Never a retry. */
  revision: number
  source: TrajectorySource
  /** UTC time on the execution host. It never orders events. */
  observedAt: Known<string>
  scope: TrajectoryScope
  actor: {
    kind: 'user' | 'agent' | 'subagent' | 'host' | 'unknown'
    id: Known<string | null>
  }
  /** Unique within the attempt. A start and its end share one. */
  span: string
  /** `null` is a root. An unreported parent is unknown. Parallel calls share a parent. */
  parentSpan: Known<string | null>
  provenance: {
    producer: string
    producerVersion: Known<string>
    /** `inferred` events can't claim a known outcome or interrupted effect. */
    basis: 'observed' | 'imported' | 'inferred'
  }
  /** Workspace snapshot this happened on. `null` when there is none. */
  snapshot: Known<TrajectoryReference | null>
  coverage: { status: 'complete' | 'partial' | 'unknown'; missing: string[] }
  recovery?: Known<TrajectoryRecovery>
  context?: Known<TrajectoryContext>
}

export type TrajectoryOrigin =
  | { kind: 'new' | 'resume' }
  | {
      kind: 'fork' | 'reset' | 'retry' | 'child'
      parent: TrajectoryAttemptReference
      /** Event in the parent attempt this one started from. */
      at: Known<string>
    }

type ToolIdentity = { type: 'tool'; call: string; name: Known<string> }
type ChildIdentity = { type: 'child'; child: Known<TrajectoryAttemptReference> }

export type TrajectoryBody =
  | {
      type: 'launch'
      agent: string
      model: Known<TrajectoryModel>
      origin: TrajectoryOrigin
    }
  | {
      type: 'usage'
      /** One model request. Its streaming updates are revisions of one event. */
      inference: string
      model: Known<TrajectoryModel>
      retryOf: Known<string | null>
      /** `replayed` when a recorded response was handed back, so nothing new was billed. */
      charge: Known<'new' | 'replayed'>
      /** `input` includes both cache counts, and `output` includes reasoning. */
      tokens: {
        input: Known<number>
        output: Known<number>
        cacheRead: Known<number>
        cacheWrite: Known<number>
        reasoning: Known<number>
      }
      cost: Known<{
        currency: string
        /** Millionths of the currency, as text. */
        micros: string
        quality: 'reported' | 'estimated' | 'partial'
      }>
    }
  | (ToolIdentity & { phase: 'started'; retryOf: Known<string | null> })
  | (ToolIdentity & {
      phase: 'ended'
      outcome: Known<TrajectoryOutcome>
      durationMs: Known<number>
    })
  | (ChildIdentity & { phase: 'started' })
  | (ChildIdentity & { phase: 'ended'; outcome: Known<TrajectoryOutcome> })
  | { type: 'task'; phase: 'parked' | 'woken'; task: string }
  | {
      type: 'edit'
      /** Project-local fingerprint of the file. Never a path. */
      file: Known<string>
      change: Known<'created' | 'modified' | 'deleted' | 'renamed'>
      addedLines: Known<number>
      removedLines: Known<number>
    }
  | {
      type: 'check'
      check: string
      status: CheckStatus
      evidence: TrajectoryReference[]
    }
  | {
      type: 'compaction'
      trigger: Known<'automatic' | 'manual'>
      tokensBefore: Known<number>
      tokensAfter: Known<number>
      outcome: Known<TrajectoryOutcome>
    }
  | {
      type: 'intervention'
      action: 'approve' | 'deny' | 'answer' | 'steer' | 'stop' | 'override'
    }
  | {
      type: 'settlement'
      target: 'turn' | 'attempt' | 'run'
      outcome: Known<TrajectoryOutcome>
    }

export type TrajectoryEvent = TrajectoryEnvelope & TrajectoryBody
export type TrajectoryEventType = TrajectoryEvent['type']

export type TrajectoryPosition = {
  id: string
  project: string
  host: string
  source: string
  epoch: string
  sequence: Known<number>
}

export type TrajectoryRead =
  | { status: 'read'; event: TrajectoryEvent }
  | { status: 'skipped'; reason: 'unsupported_version'; position: TrajectoryPosition | null }
  | { status: 'rejected'; reason: 'malformed_event' }

/** Validates wire data as received. It never throws on a bad value. */
export function readTrajectoryEvent(value: unknown): TrajectoryRead

export type TrajectoryCapabilities = {
  eventVersions: number[]
  recoveryVersions: number[]
  /** Absent from an older peer, which rejects an event with a `context`. */
  contextVersions?: number[]
  /** Event types this side reports or wants. */
  types: string[]
  /** Whether this side offers, or wants, a history reader. */
  history: boolean
}

export type TrajectoryAgreement = {
  /** Highest shared version, or `null` when nothing can be exchanged. */
  eventVersion: number | null
  recoveryVersion: number | null
  /** Send `context` only when this is a number. */
  contextVersion: number | null
  types: string[]
  /** Wanted types the other side never reports: their absence is unknown, not zero. */
  unreported: string[]
  history: boolean
}

/** Both arguments can be wire data. An older peer that sends nothing agrees to nothing. */
export function negotiateTrajectory(offer: unknown, need: unknown): TrajectoryAgreement

export type TrajectoryReceipt = {
  status:
    | 'accepted'
    | 'revised'
    | 'duplicate'
    /** A newer revision is already held. */
    | 'superseded'
    | 'skipped'
    | 'rejected'
    | 'dropped'
  id: string | null
  reason:
    | 'unsupported_version'
    | 'malformed_event'
    /** One ID and revision arrived with two contents. The first is kept. */
    | 'revision_conflict'
    /** Send it again in another batch. */
    | 'batch_limit'
    | 'capacity'
    | null
}

export type TrajectoryCoverage = {
  held: number
  skipped: number
  rejected: number
  conflicts: number
  dropped: number
  /** Deliveries whose sequence was not tracked, so `missing` can overstate the loss. */
  untracked: number
  /** Sequences no delivery accounted for. A lost tail can't be seen here. */
  missing: {
    project: string
    host: string
    source: string
    epoch: string
    from: number
    to: number
  }[]
}

export type TrajectoryHistoryQuery = {
  project: string
  host: string
  run?: string | null
  /** `null` reads from the start. */
  cursor?: string | null
  limit?: number
}

export type TrajectoryHistoryPage =
  | {
      status: 'page'
      /** In the order they were last revised, so a corrected event is read again. */
      events: TrajectoryEvent[]
      /** Always usable to continue, also when `more` is false. */
      cursor: string
      more: boolean
    }
  /** The cursor can't be continued. Read again from `null`. */
  | { status: 'reset'; reason: string }

export type TrajectoryConsumer = {
  capabilities: TrajectoryCapabilities
  /** One receipt per value, in order. Values past the batch limit are not read. */
  accept(batch: readonly unknown[]): Promise<TrajectoryReceipt[]>
  coverage(): Promise<TrajectoryCoverage>
}

export type TrajectoryHistoryReader = {
  read(query: TrajectoryHistoryQuery): Promise<TrajectoryHistoryPage>
}

export type TrajectoryAdapter = TrajectoryConsumer & { history?: TrajectoryHistoryReader }

/** A `null` run purges everything held for the project on that host. */
export type TrajectoryPurgeScope = { project: string; host: string; run: string | null }

/** An adapter that keeps events and can forget them. */
export type TrajectoryStore = TrajectoryAdapter & {
  history: TrajectoryHistoryReader
  /** Afterwards the scope reads empty. A purged event that is sent again is accepted again. */
  purge(scope: TrajectoryPurgeScope): Promise<{ purged: number }>
}

export type TrajectoryNode = {
  /** Unique within the attempt, such as `tool:<call>` or `usage:<inference>`. */
  id: string
  type: TrajectoryEventType
  /** Node ID, or `null` for a root. */
  parent: Known<string | null>
  retryOf: Known<string | null>
  /** `null` for a type with no outcome. A call nobody closed is `missing_close`. */
  outcome: Known<TrajectoryOutcome> | null
  /** Set on usage only. Bill a node only when this is `new`. */
  charge: Known<'new' | 'replayed'> | null
  /** Distinct signal IDs, so a repeated wake counts once. */
  signals: string[]
  events: string[]
  replays: string[]
}

export type TrajectoryAttempt = {
  project: string
  host: string
  run: string
  attempt: string
  sessions: string[]
  origin: Known<TrajectoryOrigin>
  outcome: Known<TrajectoryOutcome>
  nodes: TrajectoryNode[]
  /** What the held events leave open. An empty list doesn't prove the trace is whole. */
  gaps: { reason: string; node: string | null }[]
}

export type TrajectoryGraph = {
  attempts: TrajectoryAttempt[]
  /** One entry per effect, however often it was executed, woken or replayed. */
  operations: {
    project: string
    host: string
    operation: string
    executions: { run: string; attempt: string; node: string }[]
    replays: string[]
  }[]
}

/** Sorted by identity, so the same events give the same graph in any delivery order. */
export function projectTrajectory(events: readonly TrajectoryEvent[]): TrajectoryGraph

/** Equal text for two deliveries of one fact, whenever, wherever and however each was seen. */
export function trajectoryFact(event: TrajectoryEvent): string

export function createMemoryTrajectory(options?: {
  /** New events past this are dropped and counted. Revisions of held events still apply. */
  maxEvents?: number
  /** Random by default. A name no other instance uses, so another's cursor is refused. */
  epoch?: string
}): TrajectoryStore
