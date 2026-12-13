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
  'unavailable'
] as const
export type MercuryToolRefusalCode = (typeof MERCURY_TOOL_REFUSAL_CODES)[number]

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
}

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
  /** Plans the model's request against the revision it names; a moved record is refused. */
  plan(caller: MercuryToolCaller, args: Record<string, unknown>): MercuryProposalPlan
  /** Plans `payload` against the record as it is now: a retry, or a restore to a rollback snapshot. */
  replan(
    caller: MercuryToolCaller,
    target: MercuryProposalTarget,
    payload: Record<string, unknown>
  ): MercuryProposalPlan
  apply(
    actor: MercuryProposalActor,
    target: MercuryProposalTarget,
    baseRevision: string,
    payload: Record<string, unknown>
  ): Promise<MercuryApplyResult>
}

/** A typed read Quirky serves directly, beside the gate's read verbs. */
export type MercuryResourceRead = {
  name: string
  description: string
  roles: readonly MercuryToolRole[]
  args: z.ZodType<Record<string, unknown>>
  read(caller: MercuryToolCaller, args: Record<string, unknown>): unknown
}
