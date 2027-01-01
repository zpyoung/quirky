// Which task belongs to which chat, what ended and what is still owed: the shared parent/child record
// (`child-tasks`), kept on the chat journal database. One tree is one delegation; closing it says that
// the lead has the results, so only an open tree is ever delivered.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  ChildRelation,
  ChildReservation,
  ChildTaskEvent,
  ChildTasksView
} from '../../../packages/plugin-sdk/child-tasks'
import { childTaskTables, foldSavedChildTasks } from '../../plugins/plugin-child-task-store'
import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'

const OWNER = 'quirky:delegation'
const treeRow = z.object({ root: z.string(), project: z.string() })
const savedSession = z.object({ sessionId: z.string().nullable() })

/** `monitor` only watches: it can't spend, write or hold up its lead, and outlives a cancel. */
type TaskRole = 'required' | 'background' | 'monitor'
const RELATIONS: Record<TaskRole, ChildRelation> = {
  required: { blocksCompletion: true, cancelWithParent: true, sharesBudget: true },
  background: { blocksCompletion: false, cancelWithParent: true, sharesBudget: true },
  monitor: { blocksCompletion: false, cancelWithParent: false, sharesBudget: false }
}

export type LedgerRoot = { id: string; projectKey: string }

/** Starts the id of a tree whose lead runs the children itself (Pi Durable). */
export const LEAD_RUN_ROOT_PREFIX = 'pd-'

/** Such a lead goes on with its children after a restart, so nobody else ends or reports them. */
export const isRunByLead = ({ id }: LedgerRoot): boolean => id.startsWith(LEAD_RUN_ROOT_PREFIX)

export type LedgerTask = {
  id: string
  role: TaskRole
  reviews: boolean
  /** Its own workspace when it writes; the lead's otherwise. */
  workspaceId: string
  writes: boolean
  budgetMicros: number
  /** False only for practice work that cannot spend: attaches with no reservation bound. */
  metered?: boolean
}
/** `partial` is a minimum: a turn that was cut short may have cost more. */
export type TaskCost = { micros: number; quality: 'reported' | 'estimated' | 'partial' }
type TaskEnding = {
  outcome: 'succeeded' | 'failed' | 'cancelled'
  /** Null when nobody can say that its program is gone. */
  proof: 'exited' | 'not-sent' | null
  /** Null when nobody measured it. */
  cost: TaskCost | null
}

const FIRST_ATTEMPT = 1
/** An event as its caller writes it; the ledger adds the time and the parent's generation. */
type Fact = (generation: number, at: number) => ChildTaskEvent

export class DelegationLedger {
  private prepared: Database.Database | null = null

  constructor(
    private readonly database: () => JournalHostDatabase,
    private readonly now: () => number
  ) {}

  private db(): Database.Database {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      throw new Error('Quirky can’t save chat records right now.')
    }
    if (this.prepared !== database.db) {
      database.db.exec(childTaskTables)
      this.prepared = database.db
    }
    return database.db
  }

  /** Applies all of `facts`, or none and throws what refused them. */
  private apply({ id, projectKey }: LedgerRoot, facts: readonly Fact[]): ChildTasksView {
    const db = this.db()
    const fold = (events: ChildTaskEvent[]) =>
      foldSavedChildTasks(
        db,
        IDENTITY,
        { owner: OWNER, projectKey, rootId: id, events },
        this.now()
      )
    db.exec('BEGIN IMMEDIATE')
    try {
      const generation = fold([]).children?.generation ?? 1
      const { outcomes, children } = fold(facts.map((fact) => fact(generation, this.now())))
      const refused = outcomes.find((outcome) => !outcome.ok)
      if (!children || (refused && !refused.ok)) {
        throw new Error(refused && !refused.ok ? refused.reason : 'parent-unknown')
      }
      db.exec('COMMIT')
      return children
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }

  /** Reserves every task before anything is sent. */
  open(
    root: LedgerRoot,
    lead: { sessionId: string; hostId: string },
    tasks: readonly LedgerTask[]
  ): ChildTasksView {
    const spending = tasks.filter(({ role }) => RELATIONS[role].sharesBudget)
    const { hostId } = lead
    return this.apply(root, [
      (generation) => ({
        type: 'open',
        rootId: root.id,
        projectKey: root.projectKey,
        hostId,
        sessionId: lead.sessionId,
        generation,
        policy: 'all-settled',
        allowance: {
          id: root.id,
          parentId: null,
          state: 'open',
          // Each task's own deadline starts when a person has let it start, so none is set here.
          limits: {
            costMicros: spending.reduce((sum, { budgetMicros }) => sum + budgetMicros, 0),
            concurrency: Math.max(1, spending.length)
          }
        }
      }),
      ...tasks.map((task) => this.attachFact(root, hostId, task))
    ])
  }

  private attachFact(root: LedgerRoot, hostId: string, task: LedgerTask): Fact {
    const reservation: ChildReservation | null = RELATIONS[task.role].sharesBudget
      ? {
          opId: operationOf(task.id),
          digest: createHash('sha256').update(JSON.stringify(task)).digest('hex'),
          allowanceId: root.id,
          kind: task.reviews ? 'reviewer' : 'worker',
          pool: 'work',
          round: null,
          slots: 1,
          uses: {},
          ...(task.metered === false
            ? {
                metered: false,
                bound: { costMicros: null, activeMs: null },
                boundKind: { costMicros: 'none', activeMs: 'none' }
              }
            : {
                metered: true,
                bound: { costMicros: task.budgetMicros, activeMs: null },
                boundKind: { costMicros: 'estimate', activeMs: 'none' }
              })
        }
      : null
    return (generation, at) => ({
      type: 'attach',
      generation,
      attempt: FIRST_ATTEMPT,
      opId: operationOf(task.id),
      at,
      child: {
        id: task.id,
        parentId: root.id,
        projectKey: root.projectKey,
        hostId,
        workspaceId: task.workspaceId,
        writes: task.writes,
        leaseId: null,
        relation: RELATIONS[task.role]
      },
      reservation
    })
  }

  /**
   * Opens a tree whose children attach as they appear (Pi Durable), with the aggregate
   * limits later reservations draw on. Replayed opens keep the first limits, as in open.
   */
  openTree(
    root: LedgerRoot,
    lead: { sessionId: string; hostId: string },
    limits: { costMicros: number; concurrency: number }
  ): ChildTasksView {
    return this.apply(root, [
      (generation) => ({
        type: 'open',
        rootId: root.id,
        projectKey: root.projectKey,
        hostId: lead.hostId,
        sessionId: lead.sessionId,
        generation,
        policy: 'all-settled',
        allowance: {
          id: root.id,
          parentId: null,
          state: 'open',
          limits: { costMicros: limits.costMicros, concurrency: limits.concurrency }
        }
      })
    ])
  }

  /** Attaches one later-appearing task to an open tree; the fold replays a duplicate attach. */
  attach(
    root: LedgerRoot,
    lead: { sessionId: string; hostId: string },
    task: LedgerTask
  ): ChildTasksView {
    return this.apply(root, [this.attachFact(root, lead.hostId, task)])
  }
  /** Right before a task's session is made. */
  dispatch(root: LedgerRoot, childId: string): ChildTasksView {
    return this.apply(root, [
      (generation, at) => ({ type: 'dispatch', generation, childId, attempt: FIRST_ATTEMPT, at })
    ])
  }

  working(root: LedgerRoot, childId: string, sessionId: string): ChildTasksView {
    const seen = { childId, attempt: FIRST_ATTEMPT }
    return this.apply(root, [
      (_generation, at) => ({ type: 'bind', ...seen, sessionId, at }),
      (_generation, at) => ({ type: 'observe', ...seen, state: 'working', at })
    ])
  }

  ended(root: LedgerRoot, childId: string, ending: TaskEnding): ChildTasksView {
    const seen = { childId, attempt: FIRST_ATTEMPT }
    const { outcome, proof, cost } = ending
    return this.apply(root, [
      ...(cost === null || proof === 'not-sent'
        ? []
        : [
            (_generation: number, at: number): ChildTaskEvent => ({
              type: 'usage',
              ...seen,
              cumulativeMicros: cost.micros,
              quality: cost.quality,
              final: true,
              at
            })
          ]),
      (_generation, at) => ({ type: 'end', ...seen, outcome, proof, at })
    ])
  }

  /** Asks every task that depends on the lead to stop; a monitor carries on. */
  cancel(root: LedgerRoot): ChildTasksView {
    return this.apply(root, [(generation, at) => ({ type: 'cancel', generation, at })])
  }

  /** The reservation bound held for one child attempt; null when it never reserved. */
  reservedMicros(root: LedgerRoot, childId: string): number | null {
    try {
      const row = this.db()
        .prepare('SELECT tree FROM child_trees WHERE owner=? AND project=? AND root=?')
        .get(OWNER, root.projectKey, root.id) as { tree: string } | undefined
      if (!row) {
        return null
      }
      const tree = JSON.parse(row.tree) as {
        budget?: {
          operations?: Record<string, { request?: { bound?: { costMicros?: number | null } } }>
        }
      }
      return tree.budget?.operations?.[operationOf(childId)]?.request?.bound?.costMicros ?? null
    } catch {
      return null
    }
  }
  /** This start of Quirky has seen nothing of the delegation yet. */
  resume(root: LedgerRoot): ChildTasksView {
    return this.apply(root, [
      (generation, at) => ({ type: 'resume', generation: generation + 1, at })
    ])
  }

  /** Says that the lead has the results. False when it had them already, or work is still open. */
  delivered(root: LedgerRoot): boolean {
    if (this.view(root)?.state === 'closed') {
      return false
    }
    try {
      this.apply(root, [(generation) => ({ type: 'close', generation })])
      return true
    } catch {
      return false
    }
  }

  view({ id, projectKey }: LedgerRoot): ChildTasksView | null {
    return foldSavedChildTasks(
      this.db(),
      IDENTITY,
      { owner: OWNER, projectKey, rootId: id, events: [] },
      this.now()
    ).children
  }

  /** Micros still held for this tree's unsettled work: held bounds, or the whole allowance
   *  limit when nobody can say how much of it is settled. Unknown spend stays reserved. */
  heldMicros(root: LedgerRoot): number {
    const budget = this.view(root)?.budget
    return budget?.heldMicros ?? budget?.limitMicros ?? 0
  }

  /** Spend settled delegates already charged against this lead's shared cap, across every
   *  tree it opened, closed ones included: delegate spend never appears on the lead's own
   *  journal, so the ledger is where it is still counted. Null when any tree's spend cannot
   *  be read: unknown, and unknown stays reserved. */
  spentMicrosForLead(leadSessionId: string): number | null {
    let total = 0
    for (const row of this.db()
      .prepare('SELECT root,project,tree FROM child_trees WHERE owner=? ORDER BY rowid')
      .all(OWNER)) {
      const { root, project } = treeRow.parse(row)
      const { sessionId } = savedSession.parse(JSON.parse(String(row.tree)))
      if (sessionId !== leadSessionId) {
        continue
      }
      const spent = this.view({ id: root, projectKey: project })?.budget?.spentMicros
      if (spent === null || spent === undefined) {
        return null
      }
      total += spent
    }
    return total
  }

  /** Every delegation whose results nobody has yet, oldest first, with the chat that asked. */
  owed(): (LedgerRoot & { leadSessionId: string })[] {
    return this.db()
      .prepare(
        "SELECT root,project,tree FROM child_trees WHERE owner=? AND state<>'closed' ORDER BY rowid"
      )
      .all(OWNER)
      .flatMap((row) => {
        const { root, project } = treeRow.parse(row)
        const { sessionId } = savedSession.parse(JSON.parse(String(row.tree)))
        return sessionId === null
          ? []
          : [{ id: root, projectKey: project, leadSessionId: sessionId }]
      })
  }
}

const operationOf = (taskId: string): string => `${taskId}:${FIRST_ATTEMPT}`

/** The store asks for a plugin's identity; the host has none, and names the owner itself. */
const IDENTITY = {
  scope: OWNER,
  pluginKey: OWNER,
  projectId: OWNER,
  generation: '1',
  launchLimit: 0,
  guard: new Int32Array([1]),
  schema: 1,
  handlers: []
}
