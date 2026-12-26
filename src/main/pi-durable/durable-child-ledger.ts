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
export class PiDurableChildLedger {
  constructor(
    private readonly ledger: DelegationLedger,
    private readonly root: LedgerRoot,
    private readonly lead: { sessionId: string; hostId: string },
    private readonly workspaceId: string,
    private readonly boundMicros: () => number | null
  ) {}

  view(): ChildTasksView | null {
    return this.ledger.view(this.root)
  }

  private bound(): number | null {
    const authorized = this.boundMicros()
    if (authorized === null) {
      return null
    }
    const remaining = this.ledger.view(this.root)?.budget?.remainingMicros
    return remaining === undefined || remaining === null
      ? authorized
      : Math.min(authorized, Math.max(0, remaining))
  }

  private task(id: string, detached: boolean, bound: number): LedgerTask {
    return {
      id,
      role: detached ? 'monitor' : 'required',
      reviews: false,
      workspaceId: this.workspaceId,
      writes: false,
      budgetMicros: bound
    }
  }

  private open(bound: number): void {
    this.ledger.openTree(this.root, this.lead, {
      costMicros: bound,
      concurrency: PI_DURABLE_MAX_CHILDREN
    })
  }

  /** Reserves one child before the worker creates it. Throws when no authorized budget is known. */
  admit(parentTaskId: string, detached: boolean): void {
    const childId = `admitted:${parentTaskId}`
    const view = this.ledger.view(this.root)
    const known = view?.children.find((child) => child.id === childId)
    if (known) {
      if (known.endedAt === null) {
        this.ledger.dispatch(this.root, childId)
      }
      return
    }
    const bound = this.bound()
    if (bound === null) {
      throw new Error('child-budget-unknown')
    }
    if (!view) {
      this.open(bound)
    }
    this.ledger.attach(this.root, this.lead, this.task(childId, detached, bound))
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
      const bound = this.bound()
      if (bound === null) {
        throw new Error('child-budget-unknown')
      }
      if (!view) {
        this.open(bound)
      }
      this.ledger.attach(this.root, this.lead, this.task(frame.child, frame.detached, bound))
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
