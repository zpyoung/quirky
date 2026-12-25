/**
 * The parts of a chat that switched harnesses: one dormant segment per earlier stretch driven by
 * another agent, and the handoff owed to the next send after a switch.
 *
 * The record's top-level fields keep describing the live segment, so a build that predates
 * switching still reads a switched record as a valid single-agent one. Everything here is read and
 * written only by builds that know segments.
 */

import {
  isAgentSessionAccountHome,
  type AgentSessionAccountHome
} from './agent-session-account-home'
import { isAgentSessionLaunchArgs } from './agent-session-launch-args'
import {
  isAgentSessionProviderContextBoundary,
  type AgentSessionProviderContextBoundary
} from './agent-session-provider-context'
import {
  decodePersistedAgentSessionProviderHandleChain,
  encodePersistedAgentSessionProviderHandleChain,
  isAgentSessionProviderHandleChain,
  type AgentSessionProviderHandleLink,
  type PersistedAgentSessionProviderHandleLink,
  type StructuredAgentId
} from './agent-session-provider-handle'
import { isStructuredAgentId } from './agent-session-provider-handle-encoding'
import { isAgentSessionOptions } from './agent-session-persisted-options'

/** `seg_` plus a uuid, minted by the host when a segment is created. */
export type AgentSessionSegmentId = string

export const MAX_AGENT_SESSION_DORMANT_SEGMENTS = 32
/** Bounds the persisted handoff so one switch cannot grow a record without limit. */
export const MAX_AGENT_SESSION_CARRIED_PROMPTS = 64
export const MAX_AGENT_SESSION_HANDOFF_TEXT_CHARS = 262_144

const MAX_ID_LENGTH = 512
const SEGMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

/** One earlier stretch of the chat, driven by one agent and now at rest. */
export type AgentSessionDormantSegment = {
  segmentId: AgentSessionSegmentId
  provider: StructuredAgentId
  providerHandleChain: AgentSessionProviderHandleLink[]
  providerContextBoundary?: AgentSessionProviderContextBoundary
  accountHome: AgentSessionAccountHome
  options?: Record<string, string>
  permissionMode?: string
  launchArgs?: string[]
  /** The record's fence when this segment went dormant. */
  endedAtFence: number
  /** The last journal item this segment's agent knows of; null when it knows of none. */
  endedAfterItemId: string | null
}

/** A dormant segment as a record row stores it: only its handle chain has a stored form. */
export type PersistedAgentSessionDormantSegment = Omit<
  AgentSessionDormantSegment,
  'providerHandleChain'
> & {
  providerHandleChain: PersistedAgentSessionProviderHandleLink[]
}

/** A prompt the old agent was waiting on when the chat switched, restated for the new one. */
export type AgentSessionCarriedPrompt = {
  kind: 'approval' | 'question'
  fromAgent: StructuredAgentId
  text: string
}

/** What the next send owes the new live agent; cleared once the handoff is sent. */
export type AgentSessionPendingHandoff = {
  /** The switch journal item revised with the handoff once it is sent. */
  switchItemId: string
  kind: 'full' | 'catch-up'
  /** Catch-up: the first item after the resumed segment ended. */
  sinceItemId: string | null
  /** Rewind or fork to an earlier turn: the last item to include. */
  untilItemId: string | null
  carriedPrompts: AgentSessionCarriedPrompt[]
  planDraft: { text: string } | null
}

function isBoundedId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
}

function isBoundedHandoffText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_AGENT_SESSION_HANDOFF_TEXT_CHARS
}

export function isAgentSessionSegmentId(value: unknown): value is AgentSessionSegmentId {
  return typeof value === 'string' && SEGMENT_ID_PATTERN.test(value)
}

function readField(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/**
 * Whether a value is a dormant segment holding in-memory handles. The chain follows the rules the
 * record's own chain does: one namespace, never-decreasing fences, at most 256 links; and it
 * belongs to the segment's agent.
 */
export function isAgentSessionDormantSegment(value: unknown): value is AgentSessionDormantSegment {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const field = (key: keyof AgentSessionDormantSegment): unknown => readField(value, key)
  const providerHandleChain = field('providerHandleChain')
  const provider = field('provider')
  if (
    !isAgentSessionSegmentId(field('segmentId')) ||
    !isStructuredAgentId(provider) ||
    !isAgentSessionProviderHandleChain(providerHandleChain)
  ) {
    return false
  }
  const head = providerHandleChain.at(-1)
  return (
    (!head || head.handle.agent === provider) &&
    (field('providerContextBoundary') === undefined ||
      isAgentSessionProviderContextBoundary(field('providerContextBoundary'))) &&
    isAgentSessionAccountHome(field('accountHome')) &&
    (field('options') === undefined || isAgentSessionOptions(field('options'))) &&
    (field('permissionMode') === undefined || isBoundedId(field('permissionMode'))) &&
    (field('launchArgs') === undefined || isAgentSessionLaunchArgs(field('launchArgs'))) &&
    isNonNegativeSafeInteger(field('endedAtFence')) &&
    (field('endedAfterItemId') === null || isBoundedId(field('endedAfterItemId')))
  )
}

/** The in-memory segment a stored one names, or null when its chain or any other field is invalid. */
export function decodePersistedAgentSessionDormantSegment(
  value: unknown
): AgentSessionDormantSegment | null {
  if (typeof value !== 'object' || value === null || !('providerHandleChain' in value)) {
    return null
  }
  const providerHandleChain = decodePersistedAgentSessionProviderHandleChain(
    value.providerHandleChain
  )
  if (!providerHandleChain) {
    return null
  }
  const decoded = { ...value, providerHandleChain }
  return isAgentSessionDormantSegment(decoded) ? decoded : null
}

export function isPersistedAgentSessionDormantSegment(value: unknown): boolean {
  return decodePersistedAgentSessionDormantSegment(value) !== null
}

/** The segment as a row stores it; Claude and Codex handles keep the typed form older builds read. */
export function encodeAgentSessionDormantSegment(
  segment: AgentSessionDormantSegment
): PersistedAgentSessionDormantSegment {
  return {
    ...segment,
    providerHandleChain: encodePersistedAgentSessionProviderHandleChain(segment.providerHandleChain)
  }
}

function isAgentSessionCarriedPrompt(value: unknown): value is AgentSessionCarriedPrompt {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const kind = readField(value, 'kind')
  return (
    (kind === 'approval' || kind === 'question') &&
    isStructuredAgentId(readField(value, 'fromAgent')) &&
    isBoundedHandoffText(readField(value, 'text'))
  )
}

export function isAgentSessionPendingHandoff(value: unknown): value is AgentSessionPendingHandoff {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const kind = readField(value, 'kind')
  const sinceItemId = readField(value, 'sinceItemId')
  const untilItemId = readField(value, 'untilItemId')
  const carriedPrompts = readField(value, 'carriedPrompts')
  const planDraft = readField(value, 'planDraft')
  return (
    isBoundedId(readField(value, 'switchItemId')) &&
    (kind === 'full' || kind === 'catch-up') &&
    (sinceItemId === null || isBoundedId(sinceItemId)) &&
    (untilItemId === null || isBoundedId(untilItemId)) &&
    Array.isArray(carriedPrompts) &&
    carriedPrompts.length <= MAX_AGENT_SESSION_CARRIED_PROMPTS &&
    carriedPrompts.every(isAgentSessionCarriedPrompt) &&
    (planDraft === null ||
      (typeof planDraft === 'object' &&
        planDraft !== null &&
        isBoundedHandoffText(readField(planDraft, 'text'))))
  )
}
