import type {
  EffectiveHandoffPolicy,
  HandoffPolicyRequest,
  HandoffRequest,
  HandoffResourceFound,
  HandoffResourceRef
} from './handoff.js'

export declare const HANDOFF_POLICY_FIXTURES: {
  name: string
  request: HandoffPolicyRequest
  expected:
    | { status: 'ready'; effective: EffectiveHandoffPolicy; reason: string; gaps: string[] }
    | { status: 'paused'; reason: string }
}[]

/** `policy` resolves first and fills `resolution`. `passed` and `withheld` name items by ID. */
export declare const HANDOFF_FIXTURES: {
  name: string
  policy: HandoffPolicyRequest
  request: Omit<HandoffRequest, 'resolution'>
  expected:
    | { status: 'ready'; passed: string[]; withheld: Record<string, string> }
    | { status: 'paused'; reason: string; subject?: string }
}[]

/** `expected` says for each operation why it may not be issued again, or null when it may. */
export declare const HANDOFF_INTERRUPTED_WRITE: {
  request: Omit<HandoffRequest, 'resolution'>
  expected: Record<string, string | null>
}

/** Material for a consumer to plant in its own stores, and what may reach a replacement. */
export declare const HANDOFF_SCENARIO: {
  goal: string
  constraint: string
  steering: string
  failure: string
  notes: string
  transcript: string
  scratch: string
  evaluator: string
  resources: { ref: HandoffResourceRef; found: HandoffResourceFound }[]
  /** The text of one resource that passes. It repeats Quirky's own headings, so it may only be there marked. */
  copiedClaims: string
  /** Why the resources that stay out do, in order. */
  withheldResources: string[]
  reaches: Record<Exclude<EffectiveHandoffPolicy, 'continue'>, string[]>
}
