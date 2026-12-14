// The contract between Quirky's MCP bridge for Mercury supervisors and the resources it exposes.
// A caller is always derived by Quirky from the authenticated connection and the turn Quirky itself
// dispatched; nothing a model writes into a call names who it is or what it may do.

import type { z } from 'zod'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'

export type MercuryToolRole = 'avatar' | 'bot'

/** What one chat may do through the bridge, whatever its profile's grant offers. */
export type MercuryToolScope = 'none' | 'read' | 'propose'

/** How the calling turn started: `interactive` only when Mercury-Call-Origin says so and Quirky
 *  recorded you sending the turn. Only `interactive` may propose; the others may only read. */
export type MercuryCallOrigin = 'interactive' | 'unattended' | 'delegated'

/** Who is calling: the profile Quirky launched, the chat it bound and the turn it dispatched. */
export type MercuryToolCaller = {
  role: MercuryToolRole
  slot: MercuryProfileSlot
  profileKey: string
  /** The Quirky structured session id of the chat whose turn is running. */
  sessionId: string
  /** The owner's session id the binding was made for. */
  mercurySessionId: string
  /** The admitted turn the call belongs to. */
  turnId: string
  origin: MercuryCallOrigin
  scope: MercuryToolScope
}

/** The proposer as proposals record it: no session-only detail, so a retry from another chat of
 *  the same profile is the same actor. */
export type MercuryProposalActor = {
  role: MercuryToolRole
  profileKey: string
  botId: string | null
}

export function proposalActor(caller: MercuryToolCaller): MercuryProposalActor {
  return {
    role: caller.role,
    profileKey: caller.profileKey,
    botId: caller.slot.role === 'bot' ? caller.slot.botId : null
  }
}

export const MERCURY_TOOL_REFUSAL_CODES = [
  'unauthenticated',
  'no_turn',
  'origin_unconfirmed',
  'session_ambiguous',
  'session_revoked',
  'scope_refused',
  'unknown_tool',
  'invalid_args',
  'not_found',
  'not_permitted',
  'sensitive_field',
  'no_change',
  'duplicate_proposal',
  'stale_revision',
  'proposal_closed',
  'executable_trust',
  'owner_only',
  'unavailable'
] as const
export type MercuryToolRefusalCode = (typeof MERCURY_TOOL_REFUSAL_CODES)[number]

/** The MCP tool result the bridge answers with: the `{ ok, result | error }` envelope as text. */
export function mercuryMcpToolResult(output: unknown): {
  content: { type: 'text'; text: string }[]
  isError?: true
} {
  const failed =
    typeof output === 'object' && output !== null && Reflect.get(output, 'ok') === false
  return {
    content: [{ type: 'text', text: JSON.stringify(output) }],
    ...(failed ? { isError: true as const } : {})
  }
}

/** A refusal the model sees as the tool's error result; it never carries a credential. */
export class MercuryToolRefusal extends Error {
  constructor(
    readonly code: MercuryToolRefusalCode,
    message: string,
    readonly detail: Record<string, unknown> = {}
  ) {
    super(message)
  }
}

/** A resource a proposal targets, named by kind and the domain's own id. */
export type MercuryProposalTarget = { kind: string; id: string }

/** What a proposal shows before anyone approves it, built by Quirky from fresh domain state. */
export type MercuryProposalPlan = {
  target: MercuryProposalTarget
  /** The domain record's revision the payload was computed against. */
  baseRevision: string
  /** Exactly what the write boundary applies. Canonical JSON: strings, booleans, integers. */
  payload: Record<string, unknown>
  summary: string
  /** Each resource the change touches, one line each. */
  affected: string[]
  /** Every change to what a supervisor may reach, one line each; empty when none. */
  permissionChanges: string[]
  /** The exact diff, one line each. */
  diff: string[]
  /** The record as this change leaves it, for later items of the same plan to plan against. */
  projected?: Record<string, unknown>
}

/** A resource an earlier item of the same plan creates or keeps, as later items may target it. */
export type MercuryPlannedResource = {
  target: MercuryProposalTarget
  /** `planned:<key>` until the item that creates it applies; the record's revision when it exists. */
  revision: string
  /** The record as the earlier item leaves it, for planning against. */
  record: Record<string, unknown>
}

/** What an operation planning inside a plan can see of the plan's earlier items. */
export type MercuryPlanContext = {
  /** The resource the plan item `key` creates or keeps; `@key` in an id arg names it. */
  resource(key: string): MercuryPlannedResource | null
}

export const MERCURY_PLANNED_REVISION_PREFIX = 'planned:'

/** The write boundary's answer. Stale means the record moved since the base revision. */
export type MercuryApplyResult =
  | { state: 'applied'; revision: string; rollback: Record<string, unknown> }
  | { state: 'stale'; revision: string; freshDiff: string[] }
  | { state: 'refused'; reason: string }

/**
 * One concrete, typed change Quirky can propose and apply through a domain service. `args` is the
 * domain's own validation schema with `baseRevision` added; `apply` revalidates the payload, the
 * actor's permission and the revision at the write itself, in one synchronous step before any await.
 */
export type MercuryProposalOperation = {
  /** The tool and proposal operation name, `<resource>_<verb>`. */
  name: string
  description: string
  roles: readonly MercuryToolRole[]
  args: z.ZodType<Record<string, unknown>>
  /** Fields only owner UI changes; a request naming one is refused before it is parsed. */
  sensitiveFields?: readonly string[]
  /**
   * Plans the model's request against the revision it names; a moved record is refused. Inside a
   * plan, `context` resolves the resources earlier items create, and a request without a
   * `baseRevision` plans against them.
   */
  plan(
    caller: MercuryToolCaller,
    args: Record<string, unknown>,
    context?: MercuryPlanContext
  ): MercuryProposalPlan | Promise<MercuryProposalPlan>
  /** Plans `payload` against the record as it is now: a retry, or a restore to a rollback snapshot. */
  replan(
    caller: MercuryToolCaller,
    target: MercuryProposalTarget,
    payload: Record<string, unknown>
  ): MercuryProposalPlan | Promise<MercuryProposalPlan>
  apply(
    actor: MercuryProposalActor,
    target: MercuryProposalTarget,
    baseRevision: string,
    payload: Record<string, unknown>
  ): Promise<MercuryApplyResult>
  /**
   * For an onboarding plan: the resource that already does what `args` asks, so the plan keeps it
   * instead of proposing it again. Null when nothing equivalent exists.
   */
  existing?(
    caller: MercuryToolCaller,
    args: Record<string, unknown>
  ): MercuryPlannedResource | null | Promise<MercuryPlannedResource | null>
  /**
   * After Quirky stopped mid-apply: whether the write already happened. `applied` carries the
   * result as `apply` would have returned it, so a resumed plan never repeats an effect.
   */
  recover?(
    target: MercuryProposalTarget,
    baseRevision: string,
    payload: Record<string, unknown>
  ): Promise<MercuryRecovery>
}

export type MercuryRecovery =
  | { state: 'applied'; result: Extract<MercuryApplyResult, { state: 'applied' }> }
  | { state: 'not_applied' }
  | { state: 'unknown'; reason: string }

/** A typed read Quirky serves directly, beside the gate's read verbs. */
export type MercuryResourceRead = {
  name: string
  description: string
  roles: readonly MercuryToolRole[]
  args: z.ZodType<Record<string, unknown>>
  read(caller: MercuryToolCaller, args: Record<string, unknown>): unknown
}

/** The id an arg names: `@key` resolves to the resource an earlier plan item creates or keeps. */
export function plannedId(
  value: string,
  kind: string,
  context: MercuryPlanContext | undefined
): { id: string; planned: MercuryPlannedResource | null } {
  if (!value.startsWith('@')) {
    return { id: value, planned: null }
  }
  const planned = context?.resource(value.slice(1)) ?? null
  if (planned === null || planned.target.kind !== kind) {
    throw new MercuryToolRefusal(
      'invalid_args',
      `${value} names no ${kind} an earlier item of this plan creates or keeps.`
    )
  }
  return { id: planned.target.id, planned }
}
