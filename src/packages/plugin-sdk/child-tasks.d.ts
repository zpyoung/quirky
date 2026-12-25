export const CHILD_TASKS_VERSION: 1
export const CHILD_TASKS_LIMITS: { children: number; attempts: number; depth: number }

/**
 * Fixed when the child is attached. With neither `blocksCompletion` nor `cancelWithParent` the
 * child is a detached observer: it can't spend, write, delegate, or cancel anything.
 */
export type ChildRelation = {
  blocksCompletion: boolean
  cancelWithParent: boolean
  /** It draws on the parent's allowance through its own reservation. */
  sharesBudget: boolean
}

/**
 * `all-settled` waits for every required child. `fail-fast` decides on the first that didn't
 * succeed, `first-settled` on the first to finish either way. The parent owns what is left after
 * that: it stops what it may and waits for the rest before it is complete.
 */
export type ChildPolicy = 'all-settled' | 'fail-fast' | 'first-settled'

export type ChildOutcome = 'succeeded' | 'failed' | 'cancelled' | 'unknown'

export type ChildAttemptState =
  | 'reserved'
  | 'dispatched'
  | 'working'
  /** On a person, such as a permission request. */
  | 'waiting'
  | 'idle'
  /** Nobody can say whether it still runs. Never treated as finished or detached. */
  | 'unverifiable'
  /** Ended or reported. Seen busy later, it is `working` or `waiting` again and keeps its outcome. */
  | 'done'

/** Shows that an attempt can't write any more. A reported result isn't proof of that. */
export type ChildStopProof = 'exited' | 'not-sent'

/** Provider work inside the child's own session, as the host's child-work records name it. */
export type DelegatedWork = { id: string; kind: string; state: string }

/** The budget-reservations v1 allowance, without the parts children can't use yet. */
export type ChildAllowance = {
  id: string
  parentId: string | null
  state: 'open'
  limits: { costMicros?: number; concurrency?: number }
  /** Absolute epoch ms. The first one stands through every restart. */
  deadlineAt?: number | null
}

export type ChildBudgetQuality = 'reported' | 'estimated' | 'partial' | 'unavailable'

/** The budget-reservations v1 operation. `opId` is the attempt's. */
export type ChildReservation = {
  opId: string
  digest: string
  allowanceId: string
  kind:
    | 'worker'
    | 'reviewer'
    | 'referee'
    | 'evaluator'
    | 'check'
    | 'tool'
    | 'retry'
    | 'correction'
    | 'reset'
    | 'nested-run'
  pool: 'work'
  round: null
  slots: number
  uses: Record<string, never>
  metered: boolean
  bound: { costMicros: number | null; activeMs: null }
  boundKind: { costMicros: 'enforced' | 'estimate' | 'none'; activeMs: 'none' }
}

export type ChildDescriptor = {
  id: string
  /** The root's ID or another child's. */
  parentId: string
  projectKey: string
  hostId: string
  workspaceId: string | null
  /** One writer per workspace, whether it is a worktree or a folder. */
  writes: boolean
  leaseId: string | null
  relation: ChildRelation
}

type ChildAttemptEvent = { childId: string; attempt: number; at: number }

/** `at` is epoch ms. Events with a `generation` act; the rest report what was seen. */
export type ChildTaskEvent =
  | {
      type: 'open'
      rootId: string
      projectKey: string
      hostId: string
      generation: number
      policy: ChildPolicy
      sessionId?: string | null
      allowance?: ChildAllowance | null
    }
  /** The parent came back. Older generations can't act, and running work is unverifiable. */
  | { type: 'resume'; generation: number; at: number }
  /** Save this before anything is sent. A retry needs proof that the last attempt stopped. */
  | {
      type: 'attach'
      generation: number
      child: ChildDescriptor
      attempt: number
      /** The operation ID the launch will use. */
      opId: string
      reservation?: ChildReservation | null
      at: number
    }
  /** Save this right before the launch. Checks the deadline and limits again. */
  | ({ type: 'dispatch'; generation: number } & ChildAttemptEvent)
  | ({ type: 'bind'; sessionId: string; baselineMicros?: number | null } & ChildAttemptEvent)
  | ({
      type: 'observe'
      state: 'working' | 'waiting' | 'idle' | 'unverifiable'
      /** The whole list. Omit it when this observation didn't look. */
      delegated?: DelegatedWork[]
    } & ChildAttemptEvent)
  | ({
      type: 'end'
      outcome: ChildOutcome
      basis?: 'reported' | 'stop-acknowledged'
      proof?: ChildStopProof | null
    } & ChildAttemptEvent)
  /** The session's running total. Null is unknown, never 0. */
  | ({
      type: 'usage'
      cumulativeMicros: number | null
      quality: ChildBudgetQuality
      final: boolean
    } & ChildAttemptEvent)
  /** `by` is the asking child, or null for the root. Null `childId` ends the root's own work. */
  | {
      type: 'cancel'
      generation: number
      by?: string | null
      childId?: string | null
      at: number
    }
  | { type: 'close'; generation: number }

type RecordedBy<Event> = Event extends { type: 'bind' | 'observe' }
  ? never
  : Event extends { type: 'attach' }
    ? Omit<Event, 'at' | 'child'> & {
        child: Omit<ChildDescriptor, 'hostId' | 'projectKey'> & { projectKey?: string }
      }
    : Omit<Event, 'at' | 'basis' | 'rootId' | 'projectKey' | 'hostId'>

/** What `sessionChildren.record` takes. The host adds the time and reports on sessions itself. */
export type SessionChildEvent = RecordedBy<ChildTaskEvent>

export type ChildTaskRefusal =
  | 'unsupported-version'
  | 'invalid-event'
  | 'invalid-allowance'
  | 'invalid-operation'
  | 'parent-unknown'
  | 'parent-mismatch'
  | 'parent-not-running'
  | 'stale-generation'
  | 'child-unknown'
  | 'child-mismatch'
  | 'cycle'
  | 'cross-project'
  | 'limit-exceeded'
  | 'delegate-denied'
  | 'write-denied'
  | 'spend-denied'
  | 'cancel-denied'
  | 'workspace-busy'
  | 'attempt-open'
  | 'attempt-order'
  | 'operation-mismatch'
  | 'not-reserved'
  | 'already-dispatched'
  | 'session-mismatch'
  | 'session-taken'
  | 'children-open'
  | 'allowance-unknown'
  | 'deadline-passed'
  | 'concurrency-limit'
  | 'usage-unmeasured'
  | 'limit-reached'

/** What `sessionChildren.record` can also answer, from what only the host can see. */
export type ChildTaskHostRefusal = 'lease-denied' | 'worker-cap-reached' | 'proof-denied'

export type ChildBlocker = {
  childId: string
  attempt: number
  reason:
    | 'not-started'
    | 'running'
    | 'waiting'
    | 'idle'
    | 'unverifiable'
    | 'outcome-unknown'
    | 'delegated-work'
    | 'not-stopped'
}

export type ChildTaskOutcome =
  | {
      ok: true
      /** Nothing changed: the event was applied before, or arrived too late to matter. */
      replayed?: true
      attemptState?: ChildAttemptState
      chargedMicros?: number
    }
  | {
      ok: false
      reason: ChildTaskRefusal
      dimension?: 'costMicros'
      allowanceId?: string
      attemptState?: ChildAttemptState
      blockers?: ChildBlocker[]
    }

export type SessionChildOutcome =
  | Extract<ChildTaskOutcome, { ok: true }>
  | (Omit<Extract<ChildTaskOutcome, { ok: false }>, 'reason'> & {
      reason: ChildTaskRefusal | ChildTaskHostRefusal
    })

export type ChildAttempt = {
  attempt: number
  opId: string
  generation: number
  state: ChildAttemptState
  outcome: ChildOutcome | null
  basis: 'reported' | 'stop-acknowledged' | null
  proof: ChildStopProof | null
  ran: boolean
  sessionId: string | null
  delegated: DelegatedWork[]
  observedAt: number | null
  endedAt: number | null
  cancelRequestedAt: number | null
  budget: {
    request: ChildReservation
    order: number
    state: 'reserved' | 'dispatched' | 'uncertain' | 'settled' | 'released'
    hasSource: boolean
    baselineMicros: number
    baselineKnown: boolean
    highWaterMicros: number | null
    quality: ChildBudgetQuality
    final: boolean
  } | null
}

/** Plain JSON. Its owner stores it whole and applies each event in one transaction. */
export type ChildTaskTree = {
  version: 1
  rootId: string
  projectKey: string
  hostId: string
  generation: number
  policy: ChildPolicy
  sessionId: string | null
  allowance: Required<ChildAllowance> | null
  opening: unknown
  state: 'open' | 'cancelling' | 'closed'
  decidedBy: string | null
  result?: ChildCompletion['result']
  lastOrder: number
  children: Record<string, ChildDescriptor & { attempts: ChildAttempt[] }>
}

export type ChildCompletion = {
  /** `settling` has a result and still owes proof that the rest stopped. */
  status: 'waiting' | 'settling' | 'complete'
  /** Null until it is known. `none` means no child was required, which is not a success. */
  result: 'succeeded' | 'failed' | 'cancelled' | 'none' | null
  decidedBy: string | null
  blockers: ChildBlocker[]
}

/** For showing recovery state. Holds IDs, states and times, never a prompt, answer or command. */
export type ChildTasksView = {
  version: 1
  rootId: string
  projectKey: string
  hostId: string
  generation: number
  policy: ChildPolicy
  state: ChildTaskTree['state']
  completion: ChildCompletion
  children: (ChildDescriptor &
    Omit<ChildAttempt, 'budget' | 'generation' | 'ran' | 'basis'> & {
      role: 'required' | 'background' | 'observer'
      attempts: number
      budgetState: NonNullable<ChildAttempt['budget']>['state'] | null
    })[]
  /** Workspaces a child may still write to. */
  heldWorkspaces: { workspaceId: string; childId: string; attempt: number }[]
  /** Stops asked for and not proven, children before their parents. */
  pendingStops: ChildBlocker[]
  budget: {
    allowanceId: string
    deadlineAt: number | null
    /** Null when nothing was measured. */
    spentMicros: number | null
    /** Null when some held work has no bound. */
    heldMicros: number | null
    limitMicros: number | null
    remainingMicros: number | null
    remainingIsUpperBound: boolean
    concurrency: { used: number; limit: number | null }
  } | null
}

/** Never mutates `tree`. A refused event returns it unchanged. */
export function foldChildTasks(
  tree: ChildTaskTree | null,
  event: ChildTaskEvent
):
  | { tree: ChildTaskTree; outcome: ChildTaskOutcome }
  | { tree: null; outcome: Extract<ChildTaskOutcome, { ok: false }> }

/** Null when the tree's version is unknown. */
export function describeChildTasks(tree: ChildTaskTree): ChildTasksView | null

export function heldWorkspaces(tree: ChildTaskTree): ChildTasksView['heldWorkspaces']

/**
 * How a provider's own child relates to the session that started it. Only a monitor lets the
 * session finish. Its cost is already in the session's total, so never reserve it again.
 */
export function providerChildRelation(kind: string): ChildRelation
