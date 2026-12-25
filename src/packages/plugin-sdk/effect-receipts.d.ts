/** `prepared` is for consumers that save an intent separately from dispatching it. */
export type EffectState = 'prepared' | 'executing' | 'succeeded' | 'failed' | 'canceled' | 'unknown'

/**
 * `after-failure` runs again only once nothing is proven to have started. `same-operation` also
 * resends an unresolved effect, so use it only where the receiver refuses a repeated operation ID.
 */
export type EffectPolicy = 'never' | 'after-failure' | 'same-operation'

/** Holds digests and IDs only, never a token, prompt, command, log or answer. */
export type EffectIdentity = {
  v: 1
  kind: string
  operationId: string
  hostId: string
  workspaceId: string | null
  taskId: string | null
  attempt: number | null
  inputDigest: string
  /** `null` for a folder workspace. Never make up a Git identity. */
  observedRevision: string | null
  authorizedBy: { kind: 'job-lease' | 'scope-lease' | 'owner'; id: string; epoch: number | null }
  policy: EffectPolicy
}

/** What the owner of the effect answered. `unsupported` means it has no lookup. */
export type EffectObservation = 'started' | 'not-started' | 'unknown' | 'unsupported'

/**
 * `execute` under `same-operation` means calling the same boundary with the same ID, never a new
 * one. `replay` returns the recorded result, `reconcile` asks the owner and `hold` stays unknown.
 */
export type EffectDecision = 'execute' | 'replay' | 'reconcile' | 'conflict' | 'hold'

export type EffectQuestion = {
  stored: { identity: EffectIdentity; state: EffectState } | null
  current: EffectIdentity
  observed?: EffectObservation
}

/**
 * Canonical JSON for the owner of the effect to hash into `inputDigest`. A key left `undefined`
 * counts as left out, which is how a request reads once it was sent.
 */
export function canonicalEffectInput(value: unknown): string

export function decideEffect(question: EffectQuestion): EffectDecision
