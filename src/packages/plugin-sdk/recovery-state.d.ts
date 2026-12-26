import type { ChildTasksView } from './child-tasks.js'

export const RECOVERY_STATE_VERSION: 1
export const RECOVERY_LIMITS: {
  items: number
  evidence: number
  commits: number
  idChars: number
  textChars: number
  bytes: number
}

export type RecoveryAction = 'inspect' | 'reconcile' | 'cancel' | 'retry'
export const RECOVERY_ACTIONS: readonly RecoveryAction[]

export type RecoveryCause =
  | 'launch_pending'
  | 'launch_unconfirmed'
  | 'launch_refused'
  | 'launch_unreadable'
  | 'launch_copies_unconfirmed'
  | 'start_not_confirmed'
  | 'question_sending'
  | 'question_answered'
  | 'question_with_liaison'
  | 'question_open'
  | 'question_not_allowed'
  | 'question_in_workstreams'
  | 'question_unsent'
  | 'question_unreadable'
  | 'check_running'
  | 'check_interrupted'
  | 'check_unreported'
  | 'recheck_running'
  | 'rechecks_exhausted'
  | 'earlier_check_failed'
  | 'earlier_check_unconfirmed'
  | 'earlier_check_unreported'
  | 'earlier_launch_unconfirmed'
  | 'earlier_start_not_confirmed'
  | 'workspace_release_pending'
  | 'child_not_started'
  | 'child_running'
  | 'child_waiting'
  | 'child_idle'
  | 'child_unverifiable'
  | 'child_outcome_unknown'
  | 'child_delegated_work'
  | 'child_not_stopped'

/** Why an action can't be used, or how else to do it. */
export type RecoveryBlock =
  | 'answer-in-needs-you'
  | 'in-progress'
  | 'needs-proof'
  | 'nothing-to-check'
  | 'not-offered'
  | 'run-ended'
  | 'owner-computer-only'
  | 'person-only'
  | 'read-only'
  | 'answer-loop-decision'
  | 'answer-loop-race'
  | 'answer-loop-usage'
  | 'raise-loop-limit'
  /** The action works, through that tool. */
  | 'use-runs-stop'
  | 'use-loop-resume'
  | 'use-loop-stop'

/** Names from the blocked-operation contract mean the same here. */
export type RecoveryRefusal =
  | 'wrong-scope'
  | 'stale-occurrence'
  | 'stale-revision'
  | 'not-permitted'
  | 'unsupported-capability'
  | 'owner-unreachable'
  | 'in-progress'
  | 'recently-tried'
  | 'lease-lost'
export const RECOVERY_REFUSALS: readonly RecoveryRefusal[]
export function recoveryRefusalText(reason: RecoveryRefusal): string

/** `not-tracked` and `unknown` are never a zero. */
export type RecoveryCounter<Value> =
  | { state: 'counted'; value: Value }
  | { state: 'not-tracked' }
  | { state: 'unknown' }

/** `overdue` was due then and hasn't happened. */
export type RecoveryWake =
  | { kind: 'scheduled'; at: string }
  | { kind: 'overdue'; since: string }
  | { kind: 'none' }
  | { kind: 'unknown' }

export type RecoveryItem = {
  id: string
  /** Opaque. An action names the version it was read with, so a changed item refuses it. */
  version: string
  /** An open set: show `text` for a cause you don't know. */
  cause: RecoveryCause | (string & {})
  subject: {
    kind:
      | 'stage-launch'
      | 'question'
      | 'stage-check'
      | 'workspace-release'
      | 'child-task'
      | 'check-wait'
      | 'handoff'
      | 'loop'
      | 'loop-decision'
      | 'loop-race'
      | 'loop-turn'
      | 'loop-usage'
    id: string
  }
  attempt: number | null
  since: string | null
  uncertainty: 'none' | 'outcome-unknown' | 'unreadable' | 'owner-unreachable'
  nextWake: RecoveryWake
  /** Null workspaces were not read. `held` keeps other work out of them. */
  scope: { workspaceIds: string[] | null; held: boolean }
  /** What a repeat would need: the same operation, proof that the last one stopped, or a person. */
  retryPolicy: 'same-operation' | 'after-proof' | 'person' | 'never'
  tries: { used: number; limit: number } | null
  /** References only: never what a prompt, answer, command or diagnostic says. */
  evidence: { kind: string; id: string | null; state: 'available' | 'inaccessible' | 'missing' }[]
  /** The question's own card in Needs You, or the loop decision that `loops:decide` answers. */
  decisionId: string | null
  actions: { action: RecoveryAction; available: boolean; reason?: RecoveryBlock; text?: string }[]
  /** English, for a reader that has no words of its own for `cause`. */
  text: string
}

/** Why one run is waiting, recovering or uncertain. The host that answered owns it. */
export type RecoveryState = {
  version: 1
  owner: { engine: string; projectKey: string; runId: string }
  /** Where the files are, when the run has one place. */
  workHostId: string | null
  status: string
  revision: number
  asOf: string
  /** The last durable checkpoint. It says nothing about files or the conversation. */
  taskProgress: {
    stageId: string | null
    status: string
    attempt: number | null
    round: number | null
    savedAt: string
    revision: number
  }
  /** Commits a run recorded. A run never restores files. */
  fileRecovery: {
    state: 'recorded' | 'not-recorded'
    commits: {
      workspaceId: string
      head: string | null
      changes: 'clean' | 'uncommitted' | null
      at: string
    }[]
  }
  conversation: {
    state: 'bound' | 'unconfirmed' | 'none' | 'not-tracked'
    sessionId: string | null
  }
  requiredChildren:
    | { state: 'tracked'; open: number; total: number }
    | { state: 'not-tracked' }
    | { state: 'unknown' }
  counters: {
    /** Null when nothing waits. Its age is `asOf` minus this. */
    blockedSince: RecoveryCounter<string | null>
    orphanedChildren: RecoveryCounter<number>
    unknownEffects: RecoveryCounter<number>
    duplicateSignals: RecoveryCounter<number>
  }
  items: RecoveryItem[]
  /** Items left out for size. */
  omitted: number
}

export type RecoveryItemDraft = Omit<RecoveryItem, 'actions' | 'text'> & {
  /** Only for a cause without words here. */
  text?: string
  /** Why each action can't be used. An action left out is available. */
  blocked: Partial<Record<Exclude<RecoveryAction, 'inspect'>, RecoveryBlock>>
}

export type RecoveryStateDraft = Omit<RecoveryState, 'version' | 'items' | 'omitted'> & {
  items: RecoveryItemDraft[]
  omitted?: number
}

/** Adds the words and keeps the whole within `RECOVERY_LIMITS`. */
export function describeRecoveryState(draft: RecoveryStateDraft): RecoveryState

export type RecoveryCommand = { itemId: string; version: string; action: RecoveryAction }

/** Whether a command still speaks about the current item, and its caller may use it. */
export function judgeRecoveryAction(
  state: Pick<RecoveryState, 'items'>,
  command: RecoveryCommand
): { ok: true; item: RecoveryItem } | { ok: false; reason: RecoveryRefusal }

/** What a check said when a retry ran it again. */
export type RecoveryCheckResult =
  | 'passed'
  | 'failed'
  | 'needs-approval'
  | 'check-error'
  | 'stale-discarded'

export type RecoveryOutcome = {
  status: 'applied' | 'refused'
  reason?: RecoveryRefusal
  /** Set when a retry ran a check: applied only means that it ran. */
  checkResult?: RecoveryCheckResult
  text: string
  /** Always read after the attempt. Null when the run is gone. */
  recovery: RecoveryState | null
}

/** What `describeChildTasks` says a run still waits on. Null, a tree nobody can read, is unknown. */
export function recoveryItemsFromChildren(view: ChildTasksView | null): {
  items: RecoveryItemDraft[]
  requiredChildren: RecoveryState['requiredChildren']
  orphanedChildren: RecoveryCounter<number>
}
