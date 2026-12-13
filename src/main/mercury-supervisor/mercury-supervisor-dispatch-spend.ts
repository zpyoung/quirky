import { readMercuryBudgetRef } from '../../shared/mercury-spend'
import {
  mercuryDispatchOrigins,
  type MercuryDispatchOrigin
} from '../mercury/mercury-dispatch-origins'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import type { MercuryProfileService } from '../mercury/mercury-profile-service'
import { MercuryTurnBusyError } from '../mercury/mercury-spend-gate'
import type { MercurySubmissionSpend } from '../mercury/mercury-spend-turn'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'

export type MercuryDispatchSpend =
  /** `origin` is the mark this call took, so later stages reuse it instead of taking it again. */
  | { ok: true; spend: MercurySubmissionSpend; origin: MercuryDispatchOrigin }
  | { ok: false; reason: string; busy: boolean }

/** The actor an unattended mark names for one profile. */
export function mercuryActorOf(slot: MercuryProfileSlot): string {
  return slot.role === 'bot' ? `bot:${slot.botId}` : 'avatar'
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

async function takeOrigin(
  sessionId: string,
  clientMessageId: string
): Promise<MercuryDispatchOrigin | null> {
  const direct = mercuryDispatchOrigins.take(clientMessageId)
  if (direct) {
    return direct
  }
  const queued = await queuedCardId(sessionId, clientMessageId)
  return queued === null ? null : mercuryDispatchOrigins.take(queued)
}

/**
 * Opens the spend for one dispatch from the origin Quirky's own code recorded for it: your turn,
 * or unattended work metered within its profile's limits. A message with no origin, or one marked
 * for another profile or with a budget Quirky can't read, is refused before anything is sent.
 */
export async function openMercuryDispatchSpend(
  profiles: Pick<MercuryProfileService, 'openOwnerTurn' | 'openUnattendedTurn'>,
  slot: MercuryProfileSlot,
  sessionId: string,
  clientMessageId: string
): Promise<MercuryDispatchSpend> {
  const refused = (reason: string, busy = false): MercuryDispatchSpend => ({
    ok: false,
    reason,
    busy
  })
  const origin = await takeOrigin(sessionId, clientMessageId)
  if (origin === null) {
    return refused(
      "Quirky couldn't confirm who sent this message, so Mercury didn't run it. Send it again."
    )
  }
  if (origin.kind === 'unattended' && origin.actor !== mercuryActorOf(slot)) {
    return refused('That message was meant for another Mercury profile.')
  }
  const capMicros =
    origin.kind === 'unattended' && origin.budgetRef !== null
      ? readMercuryBudgetRef(origin.budgetRef)
      : null
  if (origin.kind === 'unattended' && origin.budgetRef !== null && capMicros === null) {
    return refused("Quirky couldn't read this work's budget, so Mercury didn't run it.")
  }
  try {
    return {
      ok: true,
      origin,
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
    return refused(
      error instanceof Error ? error.message : String(error),
      error instanceof MercuryTurnBusyError
    )
  }
}
