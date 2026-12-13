import { BOT_OPEN_ITEM_STATUSES } from '../../shared/bots/bot-types'
import type { BotWorker } from '../../shared/bots/bot-worker'
import { openingWake, parentWake, subjectWake } from './bot-assignment-briefs'
import { refuseAssignment } from './bot-assignment-rules'
import type { BotAssignmentRow } from './bot-assignment-store'
import { BotAssignmentCore, type BotAssignmentCaller } from './bot-assignments'

/** Stops trying to stop a worker after this many failed attempts, and says so. */
const WORKER_STOP_ATTEMPTS = 5
const RECONCILE_BATCH = 20

/**
 * Attempts, cancellation and upkeep: the parts of an assignment's life that must survive a
 * restart, because each is written first and carried out by later passes until it took effect.
 */
export class BotAssignmentLifecycle extends BotAssignmentCore {
  /** Records a worker a bot launched from an assignment's item chat against the current attempt. */
  linkWorker(itemId: string | null, worker: BotWorker): void {
    if (itemId === null) {
      return
    }
    this.rows.write(() => {
      const row = this.rows.byItem(itemId)
      if (row === null || row.executor.kind !== 'worker') {
        return
      }
      // a worker that started after a cancellation is stopped, never adopted
      this.rows.linkWorker(
        {
          assignmentId: row.assignmentId,
          attempt: row.attempt,
          hostId: worker.hostId,
          paneKey: worker.paneKey,
          sessionId: worker.sessionId,
          agent: worker.agent,
          state: row.state === 'open' ? 'live' : 'stopping',
          stopAttempts: 0
        },
        this.now()
      )
    })
  }

  /** A worker's pane or session ended; its attempt waits for a retry instead of a guess. */
  workerGone(hostId: string, paneKey: string): void {
    this.rows.write(() => {
      for (const link of this.rows.workersIn('live', 500)) {
        if (link.hostId === hostId && link.paneKey === paneKey) {
          this.rows.moveWorkers(link.assignmentId, ['live'], 'disconnected', this.now())
        }
      }
    })
  }

  /**
   * Gives an open assignment a fresh attempt: the old attempt's workers are stopped, its result
   * no longer counts, and a late report from it is refused, so two workers never both finish.
   */
  async retry(caller: BotAssignmentCaller, assignmentId: string): Promise<BotAssignmentRow> {
    const row = this.require(assignmentId)
    if (caller.kind === 'bot') {
      const parent = row.parentAssignmentId === null ? null : this.rows.get(row.parentAssignmentId)
      if (parent === null || parent.botId !== caller.botId) {
        refuseAssignment('not-yours', 'Only you or the parent assignment’s bot can retry it.')
      }
    }
    if (row.state !== 'open') {
      refuseAssignment(row.state === 'canceled' ? 'canceled' : 'closed', 'It is no longer open.')
    }
    const next = this.rows.write(() => {
      const at = this.now()
      if (!this.rows.update(row, { attempt: row.attempt + 1 }, at)) {
        refuseAssignment('stale-revision', 'It changed; read it again and retry.')
      }
      this.rows.supersedeResults(row.assignmentId)
      this.rows.moveWorkers(
        row.assignmentId,
        ['live', 'disconnected'],
        'stopping',
        at,
        row.attempt + 1
      )
      const updated = this.require(row.assignmentId)
      this.rows.owe(openingWake(updated), at)
      this.deps.bots.addActivity(row.itemId, 'note', `Attempt ${updated.attempt} started`)
      return updated
    })
    await this.sendWakes()
    return next
  }

  /**
   * Cancels an assignment and every open one below it in one write. Their waiting wakes and
   * deliveries are withdrawn, their workers are stopped by later passes until that succeeds, and
   * no new child can open under them.
   */
  async cancelAssignment(
    caller: BotAssignmentCaller,
    assignmentId: string,
    reason: string
  ): Promise<BotAssignmentRow[]> {
    const row = this.require(assignmentId)
    this.assertCaller(caller, row, true)
    const canceled = this.rows.write(() => this.cancelTree(row, reason))
    await this.afterSettled(canceled, 'canceled', reason)
    return canceled
  }

  /** The port's cancel, used when an applied `bot_assign` is restored: false when nothing was open. */
  async cancel(assignmentId: string): Promise<boolean> {
    if (this.rows.get(assignmentId)?.state !== 'open') {
      return false
    }
    const canceled = await this.cancelAssignment(
      { kind: 'owner' },
      assignmentId,
      'Canceled when its change was restored'
    )
    return canceled.length > 0
  }

  protected cancelTree(row: BotAssignmentRow, reason: string): BotAssignmentRow[] {
    const at = this.now()
    const subtree = this.subtree(row).filter(({ state }) => state === 'open')
    const canceled: BotAssignmentRow[] = []
    for (const open of subtree) {
      if (this.rows.update(open, { state: 'canceled', cancelReason: reason }, at)) {
        this.rows.moveWorkers(open.assignmentId, ['live', 'disconnected'], 'stopping', at)
        canceled.push(this.require(open.assignmentId))
      }
    }
    const ids = canceled.map(({ assignmentId }) => assignmentId)
    this.rows.dropWakes(ids)
    const items = new Set(canceled.map(({ itemId }) => itemId))
    for (const botId of new Set(canceled.map((entry) => entry.botId))) {
      this.deps.deliveries.cancelWaiting(
        botId,
        'assignment-canceled',
        ({ trigger }) => trigger?.itemId !== undefined && items.has(trigger.itemId)
      )
    }
    const top = canceled.find(({ assignmentId }) => assignmentId === row.assignmentId)
    const parent = row.parentAssignmentId === null ? null : this.rows.get(row.parentAssignmentId)
    if (top !== undefined && parent?.state === 'open') {
      this.rows.owe(parentWake(parent, top, 'canceled', `canceled (${reason})`), at)
    }
    return canceled
  }

  /** The assignment and everything below it, parents before children. */
  subtree(row: BotAssignmentRow): BotAssignmentRow[] {
    const all = this.rows.tree(row.rootAssignmentId)
    const inside = new Set([row.assignmentId])
    const subtree: BotAssignmentRow[] = []
    for (const candidate of all) {
      if (candidate.assignmentId === row.assignmentId) {
        subtree.push(candidate)
      } else if (
        candidate.parentAssignmentId !== null &&
        inside.has(candidate.parentAssignmentId)
      ) {
        inside.add(candidate.assignmentId)
        subtree.push(candidate)
      }
    }
    return subtree
  }

  /** Closes settled items and sends the wakes a settlement owes; a crash here is redone later. */
  protected async afterSettled(
    rows: readonly BotAssignmentRow[],
    outcome: 'done' | 'canceled',
    note: string
  ): Promise<void> {
    for (const row of rows) {
      await this.deps.closeItem?.(row.itemId, outcome, note)
    }
    await this.sendWakes()
  }

  /**
   * One upkeep pass: cancels what ran past its deadline, sends owed wakes, stops retired
   * workers, and closes items a crash left open after their assignment settled.
   */
  async reconcile(): Promise<void> {
    for (const late of this.rows.openPastDeadline(this.now())) {
      const current = this.rows.get(late.assignmentId)
      if (current?.state === 'open') {
        await this.cancelAssignment({ kind: 'owner' }, current.assignmentId, 'deadline passed')
      }
    }
    await this.sendWakes()
    for (const link of this.rows.workersIn('stopping', RECONCILE_BATCH)) {
      const stopped = await (this.deps.stopWorker?.(link) ?? Promise.resolve(false)).catch(
        () => false
      )
      this.rows.write(() =>
        this.rows.settleWorkerStop(link, stopped, WORKER_STOP_ATTEMPTS, this.now())
      )
    }
    for (const row of this.rows.settledWithOpenItems(BOT_OPEN_ITEM_STATUSES)) {
      await this.deps.closeItem?.(
        row.itemId,
        row.state === 'done' ? 'done' : 'canceled',
        row.state === 'done' ? 'Assignment done' : (row.cancelReason ?? 'Assignment canceled')
      )
    }
  }

  /** Wakes the carrier of an assignment whose ground moved, such as a new head commit. */
  notifySubject(row: BotAssignmentRow, event: string, detail: string): void {
    this.rows.owe(subjectWake(row, event, detail), this.now())
  }
}
