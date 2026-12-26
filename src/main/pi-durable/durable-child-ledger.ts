import type { ChildTasksView } from '../../packages/plugin-sdk/child-tasks'
import type {
  DelegationLedger,
  LedgerRoot,
  LedgerTask
} from '../native-chat/delegation/delegation-ledger'

export type PiDurableChildFrame = {
  child: string
  parent: string
  state: string
  detached: boolean
}

/** Concurrent reservations one session allowance may hold. */
export const PI_DURABLE_MAX_CHILDREN = 16

/**
 * What one more child may reserve; null refuses admission. Zero is returned only for the
 * practice-only authorized value of zero, which the spend accessor vouches for (no chosen
 * model can spend). A positive remainder too small to slice, an exhausted remainder, and a
 * full sibling set all refuse rather than admit a child whose spend nothing bounds.
 */
export function piDurableChildAllocation(
  authorizedMicros: number | null,
  committedMicros: number,
  liveChildren: number
): number | null {
  if (authorizedMicros === null) {
    return null
  }
  // The sibling cap binds practice children too: zero-cost work is still work.
  if (liveChildren >= PI_DURABLE_MAX_CHILDREN) {
    return null
  }
  if (authorizedMicros === 0) {
    return 0
  }
  const available = authorizedMicros - committedMicros
  if (available <= 0) {
    return null
  }
  const allocation = Math.floor(available / PI_DURABLE_MAX_CHILDREN)
  return allocation > 0 ? allocation : null
}

/**
 * The authorized remaining budget an admission may draw on. Practice is inferred only when
 * no model was chosen for the session; an unknown or exhausted paid budget refuses (null),
 * never a practice zero.
 */
export function piDurableChildAuthorized(
  remainingMicros: readonly number[],
  hasChosenModel: boolean
): number | null {
  if (remainingMicros.length > 0) {
    const least = Math.min(...remainingMicros)
    return least > 0 ? least : hasChosenModel ? null : 0
  }
  return hasChosenModel ? null : 0
}

/**
 * Admission budget for a session's chosen model. Practice is exactly the practice model id;
 * a missing record or model is unknown and refuses, never a practice zero.
 */
export function piDurableChildAuthorizedFor(
  model: string | null | undefined,
  practiceModelId: string,
  remainingMicros: readonly number[]
): number | null {
  if (model === practiceModelId) {
    return 0
  }
  if (typeof model !== 'string' || model.length === 0) {
    return null
  }
  return piDurableChildAuthorized(remainingMicros, true)
}

const TERMINAL: Record<string, 'succeeded' | 'failed' | 'cancelled'> = {
  completed: 'succeeded',
  failed: 'failed',
  cancelled: 'cancelled'
}

/**
 * One durable parent task's child in the host delegation ledger, under its own root.
 * Admission happens before the worker creates a child: attach reserves against the session
 * allowance (bounded by what the host's spending record still authorizes), and only then may
 * the child spend. Frames bind the real child conversation to its admission; a frame with no
 * admission (older worker) attaches frame-first under the same bound. Required children hold
 * completion and cancel with the parent; detached children are monitors that can neither
 * spend nor be cancelled. Settlement counts the reserved bound when no measured cost exists,
 * so unknown spend stays conservative; the Mercury ledger remains the measured record.
 * Delivery closes the root only when the run ends, never mid-flight on a terminal frame.
 */
/** What admission may reserve now, and the authorized total the root allowance opens with. */
export type PiDurableChildOffer = { allocationMicros: number; authorizedMicros: number }

export class PiDurableChildLedger {
  constructor(
    private readonly ledger: DelegationLedger,
    private readonly root: LedgerRoot,
    private readonly lead: { sessionId: string; hostId: string },
    private readonly workspaceId: string,
    private readonly boundMicros: () => PiDurableChildOffer | null
  ) {}

  view(): ChildTasksView | null {
    return this.ledger.view(this.root)
  }

  rootId(): string {
    return this.root.id
  }

  /**
   * The reservation this child may make under its root allowance. Practice (zero
   * allocation under zero authorized) reserves no bound at all; paid allocation is
   * capped by what the root allowance still holds.
   */
  private offer(): PiDurableChildOffer | null {
    const offer = this.boundMicros()
    if (offer === null) {
      return null
    }
    if (offer.allocationMicros === 0) {
      return offer
    }
    const remaining = this.ledger.view(this.root)?.budget?.remainingMicros
    if (remaining === undefined || remaining === null) {
      return offer
    }
    const allocationMicros = Math.min(offer.allocationMicros, Math.max(0, remaining))
    return allocationMicros > 0 ? { ...offer, allocationMicros } : null
  }

  private task(id: string, detached: boolean, offer: PiDurableChildOffer): LedgerTask {
    return {
      id,
      role: detached ? 'monitor' : 'required',
      reviews: false,
      workspaceId: this.workspaceId,
      writes: false,
      budgetMicros: offer.allocationMicros,
      ...(offer.allocationMicros === 0 && offer.authorizedMicros === 0 ? { metered: false } : {})
    }
  }

  private open(authorizedMicros: number): void {
    this.ledger.openTree(this.root, this.lead, {
      costMicros: authorizedMicros,
      concurrency: PI_DURABLE_MAX_CHILDREN
    })
  }

  /** Reserves one child before the worker creates it. Throws when no authorized budget is known. */
  admit(parentTaskId: string, detached: boolean): void {
    const childId = `admitted:${parentTaskId}`
    const view = this.ledger.view(this.root)
    const known = view?.children.find((child) => child.id === childId)
    if (known) {
      // A known admission replays only as itself: changed required/detached ownership, a
      // terminal child, or a tree already cancelling all refuse instead of dispatching work
      // the ledger never reserved anew.
      const knownDetached = !known.relation.blocksCompletion && !known.relation.cancelWithParent
      if (known.endedAt !== null || knownDetached !== detached || view?.state !== 'open') {
        throw new Error('child-admission-conflict')
      }
      if (known.state === 'reserved') {
        this.ledger.dispatch(this.root, childId)
      }
      return
    }
    const offer = this.offer()
    if (offer === null) {
      throw new Error('child-budget-unknown')
    }
    if (!view) {
      this.open(offer.authorizedMicros)
    }
    this.ledger.attach(this.root, this.lead, this.task(childId, detached, offer))
    this.ledger.dispatch(this.root, childId)
  }

  record(frame: PiDurableChildFrame): void {
    const view = this.ledger.view(this.root)
    const direct = view?.children.find((child) => child.id === frame.child)
    // The binding persisted by working() correlates a replayed frame to its admission long
    // after it ended; an open, unbound admission matches only before its first frame.
    const bound = view?.children.find((child) => child.sessionId === frame.child)
    const admitted = view?.children.find(
      (child) =>
        child.id === `admitted:${frame.parent}` &&
        child.endedAt === null &&
        child.sessionId === null
    )
    const known = direct ?? bound ?? admitted
    if (known && known.endedAt !== null) {
      return
    }
    const outcome = TERMINAL[frame.state]
    let knownId: string
    if (!known) {
      const offer = this.offer()
      if (offer === null) {
        throw new Error('child-budget-unknown')
      }
      if (!view) {
        this.open(offer.authorizedMicros)
      }
      this.ledger.attach(this.root, this.lead, this.task(frame.child, frame.detached, offer))
      this.ledger.dispatch(this.root, frame.child)
      this.ledger.working(this.root, frame.child, frame.child)
      knownId = frame.child
    } else {
      knownId = known.id
      if (knownId !== frame.child && known.sessionId !== frame.child) {
        this.ledger.working(this.root, knownId, frame.child)
      }
    }
    if (outcome) {
      const bound = this.ledger.reservedMicros(this.root, knownId)
      this.ledger.ended(this.root, knownId, {
        outcome,
        proof: 'exited',
        cost: bound === null ? null : { micros: bound, quality: 'estimated' }
      })
    }
  }

  /** Closes the root once every child ended; called at run end, never mid-flight. */
  deliver(): void {
    const view = this.ledger.view(this.root)
    if (
      view &&
      view.children.length > 0 &&
      view.children.every((child) => child.endedAt !== null)
    ) {
      this.ledger.delivered(this.root)
    }
  }

  /** Asks required children to stop; monitors carry on, as their relation says. */
  cancel(): void {
    const view = this.ledger.view(this.root)
    if (view?.state === 'open') {
      this.ledger.cancel(this.root)
    }
  }
}
