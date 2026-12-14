import { readMercuryBudgetRef } from '../../shared/mercury-spend'
import {
  mercuryDispatchOrigins,
  mercuryRunText,
  type MercuryDispatchOrigin,
  type MercuryMessageBody,
  type MercuryOriginClaim,
  type MercuryOriginProfile
} from '../mercury/mercury-dispatch-origins'
import type { MercuryProfileRecord, MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import {
  MercuryProfileRefusedError,
  type MercuryProfileService
} from '../mercury/mercury-profile-service'
import { mercuryProfileKey } from '../mercury/mercury-profile-store'
import type { MercurySubmissionSpend } from '../mercury/mercury-spend-turn'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'

export type MercuryDispatchSpend =
  | {
      ok: true
      spend: MercurySubmissionSpend
      /** The mark this call took, so later stages reuse it instead of taking it again. */
      origin: MercuryDispatchOrigin
      /** Gives the mark back; only for a hand-over that provably sent nothing. */
      release: () => void
    }
  | { ok: false; reason: string; cause: MercuryDispatchRefusal }

/** Why Quirky didn't hand a message to Mercury, as a stable code a log may carry: never the
 *  message, a provider's words or an error's text. */
export type MercuryDispatchRefusal =
  | 'not-text'
  | 'runtime-unavailable'
  | 'held-elsewhere'
  | `origin-${Extract<MercuryOriginClaim, { ok: false }>['reason']}`
  | 'other-profile'
  | 'budget-unreadable'
  | 'assignment-refused'
  | `profile-${string}`
  | 'spend-unopened'
  | 'owner-rejected'
  | 'owner-failed'

type OriginProfiles = Pick<MercuryProfileService, 'ref'> & {
  record(slot: MercuryProfileSlot): Pick<MercuryProfileRecord, 'storeGeneration'>
}

type DispatchProfiles = OriginProfiles &
  Pick<MercuryProfileService, 'openOwnerTurn' | 'openUnattendedTurn'>

/** The actor an unattended mark names for one profile. */
export function mercuryActorOf(slot: MercuryProfileSlot): string {
  return slot.role === 'bot' ? `bot:${slot.botId}` : 'avatar'
}

/** The profile identity a mark is bound to: a reset gives the profile a new one. */
export function mercuryOriginProfile(
  profiles: OriginProfiles,
  slot: MercuryProfileSlot
): MercuryOriginProfile {
  return {
    profileKey: mercuryProfileKey(profiles.ref(slot)),
    storeGeneration: profiles.record(slot).storeGeneration
  }
}

const CLAIM_REFUSALS: Record<Extract<MercuryOriginClaim, { ok: false }>['reason'], string> = {
  unmarked:
    "Quirky couldn't confirm who sent this message, so Mercury didn't run it. Send it again.",
  claimed:
    "Mercury may already have taken this message, so Quirky won't send it twice. Check the chat, and send it again if it didn't run.",
  expired:
    "This message waited too long to be sure who sent it, so Mercury didn't run it. Send it again.",
  'changed-profile':
    "This message was queued before its Mercury profile was reset, so it didn't run. Send it again.",
  'changed-payload':
    "This message changed after Quirky recorded who sent it, so Mercury didn't run it. Send it again.",
  unavailable: "Quirky can't read its record of who sent this message, so Mercury didn't run it."
}

/** A queued card goes out under a fresh id; its mark was made under the id it was queued with. */
async function queuedCardId(sessionId: string, clientMessageId: string): Promise<string | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  const submission = (await host.conversationJournal(sessionId))
    .submissions()
    .find((entry) => entry.clientMessageId === clientMessageId)
  return submission?.queuedMessageId ?? null
}

/**
 * Opens the spend for one dispatch from the origin Quirky's own code recorded for it: your turn,
 * or unattended work metered within its profile's limits. A message with no origin, one marked
 * for another profile or generation or for other text, one an earlier hand-over took, and one
 * with a budget Quirky can't read are refused before anything is sent. A mark another process
 * made is checked again against today's consent and limits, and an assignment's against whether
 * the assignment may still spend.
 */
export async function openMercuryDispatchSpend(
  profiles: DispatchProfiles,
  slot: MercuryProfileSlot,
  sessionId: string,
  clientMessageId: string,
  body: MercuryMessageBody
): Promise<MercuryDispatchSpend> {
  const refused = (reason: string, cause: MercuryDispatchRefusal): MercuryDispatchSpend => ({
    ok: false,
    reason,
    cause
  })
  const text = mercuryRunText(body)
  if (text === null) {
    return refused('Mercury chats take text only.', 'not-text')
  }
  let profile: MercuryOriginProfile
  try {
    profile = mercuryOriginProfile(profiles, slot)
  } catch {
    return refused(CLAIM_REFUSALS.unavailable, 'origin-unavailable')
  }
  const queued = await queuedCardId(sessionId, clientMessageId)
  const claim = mercuryDispatchOrigins.claim({
    sessionId,
    dispatchId: clientMessageId,
    candidates: queued === null ? [clientMessageId] : [clientMessageId, queued],
    text,
    profile
  })
  if (!claim.ok) {
    return refused(CLAIM_REFUSALS[claim.reason], `origin-${claim.reason}`)
  }
  const fail = (reason: string, cause: MercuryDispatchRefusal): MercuryDispatchSpend => {
    claim.release()
    return refused(reason, cause)
  }
  const { origin } = claim
  if (origin.kind === 'unattended' && origin.actor !== mercuryActorOf(slot)) {
    return fail('That message was meant for another Mercury profile.', 'other-profile')
  }
  const capMicros =
    origin.kind === 'unattended' && origin.budgetRef !== null
      ? readMercuryBudgetRef(origin.budgetRef)
      : null
  if (origin.kind === 'unattended' && origin.budgetRef !== null && capMicros === null) {
    return fail(
      "Quirky couldn't read this work's budget, so Mercury didn't run it.",
      'budget-unreadable'
    )
  }
  if (origin.kind === 'unattended' && origin.assignmentId !== null) {
    // checked at every hand-over, fresh or recovered: a wake may have gone stale since it was marked
    const verdict = mercuryDispatchOrigins.assignmentVerdict({
      actor: origin.actor,
      assignmentId: origin.assignmentId,
      budgetRef: origin.budgetRef,
      attempt: origin.attempt ?? null
    })
    if (!verdict.ok) {
      return fail(`${verdict.reason} Mercury didn't run it.`, 'assignment-refused')
    }
  }
  try {
    return {
      ok: true,
      origin,
      release: claim.release,
      spend:
        origin.kind === 'owner'
          ? profiles.openOwnerTurn(slot, clientMessageId)
          : profiles.openUnattendedTurn(slot, clientMessageId, {
              assignmentId: origin.assignmentId,
              capMicros,
              parentGrantHash: null
            })
    }
  } catch (error) {
    return fail(
      error instanceof Error ? error.message : String(error),
      error instanceof MercuryProfileRefusedError
        ? `profile-${error.reason.state === 'ready' ? 'ready' : error.reason.reason}`
        : 'spend-unopened'
    )
  }
}
