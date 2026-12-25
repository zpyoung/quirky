export declare const HANDOFF_VERSION: 1
export declare const HANDOFF_POLICY_REVISION: 1
export declare const HANDOFF_ITEM_LIMIT: 128
export declare const HANDOFF_SUMMARY_LIMIT: 4000
export declare const HANDOFF_POLICIES: readonly HandoffPolicy[]

/** `adaptive` lets the engine that owns the work choose one of the other four at each reset. */
export type HandoffPolicy = EffectiveHandoffPolicy | 'adaptive'
export type EffectiveHandoffPolicy = 'continue' | 'handoff' | 'evidence-only' | 'clean'

export type HandoffChoice = { policy: EffectiveHandoffPolicy; reason: string }

/** What the host can really provide. Say `shared` or `unverified` unless something enforces more. */
export type HandoffHost = {
  freshSession: boolean
  continueSession: boolean
  workspace: 'disposable' | 'shared'
  memory: 'excluded' | 'unverified'
}

export type HandoffPolicyRequest = {
  requested: HandoffPolicy
  /** The earlier session: `lost` can't be reached, `ineligible` must not be reused. */
  session: 'eligible' | 'lost' | 'ineligible' | 'none'
  host: HandoffHost
  /** For `adaptive`: what the engine permits. All four when absent. */
  allowed?: readonly EffectiveHandoffPolicy[]
  /** For `adaptive`: the engine's own choice, used when there is no advice it allows. */
  rule?: HandoffChoice
  recommendation?: HandoffChoice | null
}

export type HandoffIsolation = {
  session: 'same' | 'fresh'
  workspace: 'same' | 'disposable' | 'shared'
  memory: 'same' | 'excluded' | 'unverified'
  /** Isolation the policy asks for and this host doesn't provide. Show these to the user. */
  gaps: string[]
}

export type HandoffPaused = {
  status: 'paused'
  reason: string
  /** The item, checkpoint or limit behind it. */
  subject: string | null
}

export type HandoffResolution =
  | {
      status: 'ready'
      requested: HandoffPolicy
      effective: EffectiveHandoffPolicy
      reason: string
      isolation: HandoffIsolation
    }
  | HandoffPaused

/**
 * One thing a replacement could be given. `kind` decides which policies pass it, and any kind this
 * version doesn't know, such as a transcript, never passes.
 */
export type HandoffItem = {
  id: string
  kind: string
  label: string
  /** Only `worker` can pass. Anything else, such as `human`, `evaluator` or `audit`, stays out. */
  audience: string
  /** A required item that can't be passed pauses the replacement. */
  required: boolean
  /** The SHA-256 that was approved, not the one found now. */
  digest: string
  /** The input snapshot it describes. A verified failure must name one. */
  appliesTo: string | null
  /** Who checked it, other than its author. */
  verifiedBy: string | null
  source: { provider: string; id: string; revision: string | null; collection: boolean } | null
  /** Asked again for the worker about to start. */
  grant: 'not-needed' | 'active' | 'withdrawn' | 'unknown'
  /** What the owner holds now: text to pass on, or a name the worker can open. */
  held: {
    digest: string | null
    text: string | null
    reference: string | null
    problem: string | null
    /** Whether the text leaves out part of its source. Absent when nothing says so. */
    completeness?: 'partial' | 'unknown'
  }
}

/** A frozen input someone approved for a worker, at one revision. */
export type HandoffResourceRef = {
  provider: string
  id: string
  revision: string
  digest: string
  required: boolean
}

/** What the provider answers when asked again for the worker about to start. */
export type HandoffResourceFound = Pick<HandoffItem, 'audience'> &
  HandoffItem['held'] & {
    collection: boolean
    grant: 'active' | 'withdrawn' | 'unknown'
    /** What its owner calls it. Without a usable one it is named by its ID and revision. */
    label?: string
  }

export type HandoffLimit = { limit: number | null; spent: number | null }

export type HandoffAllowance = {
  attempts: HandoffLimit
  activeMs: HandoffLimit
  costUsd: HandoffLimit
}

/** Something outside the workspace. `unresolved` may or may not have happened. */
export type HandoffEffect = {
  operation: string
  owner: string
  state: 'unresolved' | 'applied'
  receipt: string | null
  description: string
}

export type HandoffAuthority = { permissions: string[]; approvals: string[]; authors: string[] }

export type HandoffRequest = {
  /** Names this one start. Reuse it when the same start is tried again. */
  id: string
  /** `resume` picks up a suspended task in its own session; anything else is a new attempt. */
  start: 'new-attempt' | 'resume'
  resolution: HandoffResolution
  /** Identity of the files as they are now, or null when the owner can't establish one. */
  input: string | null
  checkpoint: { owner: string; id: string; digest: string; problem: string | null } | null
  parentAttempt: string | null
  previousAttempts: string[]
  items: HandoffItem[]
  authority: HandoffAuthority
  allowance: HandoffAllowance
  effects: HandoffEffect[]
}

export type HandoffInput = {
  id: string
  kind: string
  group: 'mandatory' | 'evidence' | 'context'
  digest: string
  source: { provider: string; id: string; revision: string | null } | null
}

/** Safe to keep and show: it holds digests and references, never the material itself. */
export type HandoffManifest = {
  version: 1
  id: string
  start: 'new-attempt' | 'resume'
  policy: {
    requested: HandoffPolicy
    effective: EffectiveHandoffPolicy
    reason: string
    revision: number
  }
  isolation: HandoffIsolation
  input: string | null
  checkpoint: { owner: string; id: string; digest: string } | null
  parentAttempt: string | null
  /** Everything the worker was given. A digest that is not here was not allowed. */
  inputs: HandoffInput[]
  authority: HandoffAuthority
  allowance: HandoffAllowance
  effects: Omit<HandoffEffect, 'description'>[]
  /** For people and later review. None of it reaches the worker. */
  audit: { previousAttempts: string[]; withheld: { id: string; reason: string }[] }
}

export type Handoff = { status: 'ready'; manifest: HandoffManifest; text: string } | HandoffPaused

export function resolveHandoffPolicy(request: HandoffPolicyRequest): HandoffResolution
export function createHandoff(request: HandoffRequest): Handoff
export function handoffTextItem(
  item: Pick<HandoffItem, 'id' | 'kind' | 'label'> &
    Partial<Pick<HandoffItem, 'required' | 'appliesTo' | 'verifiedBy'>> & {
      text: string
      digest: string
    }
): HandoffItem
export function handoffResourceItem(
  id: string,
  ref: HandoffResourceRef,
  found: HandoffResourceFound | null
): HandoffItem
/** Why an item can't be passed on under any policy, as `createHandoff` decides it. Null when it can. */
export function handoffItemProblem(item: HandoffItem, input: string | null): string | null
/** Marks every line, so no saved text can read as something Quirky says. */
export function asSavedData(text: string): string
/** A name as one line of at most 200 characters, or null when nothing of it is left. */
export function frozenInputLabel(value: unknown): string | null
/**
 * What the owning host's `{ ok, value }` answer about a frozen input means for a handoff. Null when
 * it can't be read. The host's digest covers a salt, a NUL and the text; `digestOf` is a SHA-256.
 */
export function frozenInputFound(
  ref: HandoffResourceRef,
  answer: unknown,
  digestOf: (text: string) => string
): HandoffResourceFound | null
/**
 * The place of an exact copy in its list, counted from one, or null for an item whose ID isn't
 * `resource-<index>`. Text about a copy names that place, since it can reach devices that must not
 * see the copy's own name.
 */
export function frozenInputNumber(itemId: string | null): number | null
/**
 * Why a paused handoff can't go on without `copy`, in words with no full stop. Null when `reason`
 * isn't about a copy.
 */
export function frozenInputProblem(reason: string, copy: string): string | null
/** Cuts a worker's notes to `HANDOFF_SUMMARY_LIMIT`, keeping the end. */
export function boundHandoffSummary(text: string): string
export function assessHandoffOperation(
  manifest: Pick<HandoffManifest, 'effects'>,
  operation: string
): { allowed: boolean; reason: 'already_applied' | 'outcome_unknown' | null }
