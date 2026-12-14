// Who a message bound for a Mercury chat comes from, recorded by the main-process code that sends
// it and read once by the Mercury adapter when the host hands it over. Nothing a renderer, a phone
// or the model sends can write here: owner marks come only from sends that carry your transport's
// provenance, and unattended marks only from Quirky's own schedulers. A message with no mark is
// nobody's, so Mercury never runs it.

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

/** A queued card can wait behind long turns; a mark older than this belongs to a send that never went. */
const MARK_TTL_MS = 24 * 60 * 60_000
const MAX_MARKS = 4_096

class MercuryDispatchOrigins {
  private readonly marks = new Map<string, { origin: MercuryDispatchOrigin; at: number }>()

  /** Records the origin of the message that will be dispatched as `clientMessageId`. */
  mark(clientMessageId: string, origin: MercuryDispatchOrigin, now = Date.now()): void {
    this.prune(now)
    this.marks.delete(clientMessageId)
    this.marks.set(clientMessageId, { origin, at: now })
  }

  /** The origin of one dispatch, once: a second hand-over of the same id finds nothing. */
  take(clientMessageId: string, now = Date.now()): MercuryDispatchOrigin | null {
    const entry = this.marks.get(clientMessageId)
    this.marks.delete(clientMessageId)
    return entry && now - entry.at <= MARK_TTL_MS ? entry.origin : null
  }

  private prune(now: number): void {
    for (const [id, entry] of this.marks) {
      if (now - entry.at > MARK_TTL_MS || this.marks.size >= MAX_MARKS) {
        this.marks.delete(id)
      } else {
        break
      }
    }
  }
}

export const mercuryDispatchOrigins = new MercuryDispatchOrigins()
