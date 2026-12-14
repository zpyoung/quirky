// Who a message bound for a Mercury chat comes from, recorded by the main-process code that sends
// it and claimed once by the Mercury adapter when the host hands it over. Nothing a renderer, a
// phone or the model sends can write here: owner marks come only from sends that carry your
// transport's provenance, and unattended marks only from Quirky's own schedulers. A message with
// no mark is nobody's, so Mercury never runs it. Marks are durable and bound to the chat, the
// profile generation and the exact text, so a card queued before a restart still runs as whoever
// sent it, and nothing else does.

import { createHash } from 'node:crypto'
import type { AgentJournalMessageItem } from '../../shared/agent-session-journal-types'
import type {
  MercuryDispatchOriginStore,
  MercuryOriginProfile,
  MercuryOriginRefusal
} from './mercury-dispatch-origin-store'

export type { MercuryOriginProfile } from './mercury-dispatch-origin-store'

/** Work Quirky started on a schedule or event, spending within its own limits. */
export type MercuryUnattendedOrigin = {
  kind: 'unattended'
  /** `avatar`, or `bot:<id>`; the adapter refuses a mark for any other profile than the chat's. */
  actor: string
  /** What started it: a delivery's trigger kind, `wake`, `restart` or `tidy-up`. */
  reason: string
  assignmentId: string | null
  /** The assignment's `usd-micros:<n>` budget, if it has one. */
  budgetRef: string | null
  /** The assignment attempt the wake was sent for; an origin without one acts on no assignment. */
  attempt?: number | null
}

export type MercuryDispatchOrigin = { kind: 'owner' } | MercuryUnattendedOrigin

export type MercuryMessageBody = Pick<AgentJournalMessageItem, 'blocks'>

/** The text Mercury runs for a message, or null when it carries anything but text. */
export function mercuryRunText(body: MercuryMessageBody): string | null {
  const parts: string[] = []
  for (const block of body.blocks) {
    if (block.type !== 'text') {
      return null
    }
    parts.push(block.text)
  }
  const text = parts.join('\n\n').trim()
  return text === '' ? null : text
}

function payloadSha256(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

export type MercuryOriginBinding = {
  store(): MercuryDispatchOriginStore | null
  /** The Mercury profile a chat runs on, or null for a chat Mercury doesn't run. */
  profileOf(sessionId: string): MercuryOriginProfile | null
}

export type MercuryOriginClaim =
  | {
      ok: true
      origin: MercuryDispatchOrigin
      /** Another process made the mark, so what it vouched for has to be checked again now. */
      recovered: boolean
      /** Gives the mark back after a hand-over that provably sent nothing. */
      release(): void
    }
  | { ok: false; reason: MercuryOriginRefusal | 'unavailable' }

/** What a wake for an assignment claims to be: which bot, which attempt, which budget. */
export type MercuryAssignmentWork = Pick<MercuryUnattendedOrigin, 'actor' | 'budgetRef'> & {
  assignmentId: string
  attempt: number | null
}

export type MercuryAssignmentVerdict = { ok: true } | { ok: false; reason: string }

/** Whether a wake for an assignment may still run and spend now, read from the assignments. */
export type MercuryAssignmentAuthority = (work: MercuryAssignmentWork) => MercuryAssignmentVerdict

const UNCONFIRMED: MercuryAssignmentVerdict = {
  ok: false,
  reason: "Quirky can't confirm the assignment behind this message may still spend."
}

class MercuryDispatchOrigins {
  private binding: MercuryOriginBinding | null = null
  private assignments: MercuryAssignmentAuthority | null = null

  bind(binding: MercuryOriginBinding | null): void {
    this.binding = binding
  }

  bindAssignments(authority: MercuryAssignmentAuthority | null): void {
    this.assignments = authority
  }

  /** Refused unless the bound assignments confirm the wake; a record that can't be read refuses. */
  assignmentVerdict(work: MercuryAssignmentWork): MercuryAssignmentVerdict {
    try {
      return this.assignments?.(work) ?? UNCONFIRMED
    } catch {
      return UNCONFIRMED
    }
  }

  /**
   * Records who sent the message the host will dispatch as `messageId` into `sessionId`. A chat
   * Mercury doesn't run needs no mark; a mark that can't be recorded is left out, so Mercury
   * refuses the message rather than running it as nobody's.
   */
  mark(
    target: { sessionId: string; messageId: string; body: MercuryMessageBody },
    origin: MercuryDispatchOrigin
  ): void {
    try {
      const profile = this.binding?.profileOf(target.sessionId) ?? null
      const store = this.binding?.store() ?? null
      const text = mercuryRunText(target.body)
      if (!profile || !store || text === null) {
        return
      }
      store.mark(
        {
          sessionId: target.sessionId,
          messageId: target.messageId,
          payloadSha256: payloadSha256(text)
        },
        profile,
        origin
      )
    } catch (error) {
      console.warn('[mercury] could not record who sent a message:', error)
    }
  }

  /** The origin of one hand-over of `text`, from the first of `candidates` that has a mark. */
  claim(input: {
    sessionId: string
    dispatchId: string
    candidates: readonly string[]
    text: string
    profile: MercuryOriginProfile
  }): MercuryOriginClaim {
    const store = this.binding?.store() ?? null
    if (!store) {
      return { ok: false, reason: 'unavailable' }
    }
    try {
      const claimed = store.claim({
        sessionId: input.sessionId,
        dispatchId: input.dispatchId,
        candidates: input.candidates,
        payloadSha256: payloadSha256(input.text),
        profile: input.profile
      })
      if (!claimed.ok) {
        return claimed
      }
      return {
        ok: true,
        origin: claimed.origin,
        recovered: claimed.recovered,
        release: () => {
          try {
            store.release(input.sessionId, claimed.messageId, input.dispatchId)
          } catch (error) {
            // kept claimed: the message is refused again rather than possibly run twice
            console.warn('[mercury] could not return an unsent message to its sender:', error)
          }
        }
      }
    } catch (error) {
      console.warn('[mercury] could not read who sent a message:', error)
      return { ok: false, reason: 'unavailable' }
    }
  }
}

export const mercuryDispatchOrigins = new MercuryDispatchOrigins()
