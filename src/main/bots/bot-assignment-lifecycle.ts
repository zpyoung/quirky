import { BOT_OPEN_ITEM_STATUSES } from '../../shared/bots/bot-types'
import type { BotWorker } from '../../shared/bots/bot-worker'
import { openingWake, parentWake, subjectWake } from './bot-assignment-briefs'
import { refuseAssignment } from './bot-assignment-rules'
import type { BotWorkerProbe } from '../../shared/bots/bot-worker-control'
import type { BotAssignmentRow, BotAssignmentWorkerLink } from './bot-assignment-store'
import { BotAssignmentCore, type BotAssignmentCaller } from './bot-assignments'

/** Stops trying to stop a worker after this many failed attempts, and says so. */
const WORKER_STOP_ATTEMPTS = 5
const RECONCILE_BATCH = 20
/** Matches the host's own window for claiming a launch. */
const CLAIM_WINDOW_MS = 10 * 60_000

/**
 * Attempts, cancellation and upkeep: the parts of an assignment's life that must survive a
 * restart, because each is written first and carried out by later passes until it took effect.
 */
export class BotAssignmentLifecycle extends BotAssignmentCore {
  /**
   * Records a worker a bot launched from an assignment's item chat against the current attempt.
   * A worker that reports its launch after a cancellation is stopped, never adopted. A retry that
   * reuses an older attempt's session or pane takes that worker over, so its stop is withdrawn;
   * the attempt fence alone keeps the old attempt's results out.
   */
  linkWorker(
    worker: BotWorker,
    launch: { launchHandle: string | null; launcherSessionId: string; launchProof: string | null }
  ): void {
    if (worker.itemId === null) {
      return
    }
    const itemId = worker.itemId
    this.rows.write(() => {
      const row = this.rows.byItem(itemId)
      if (row === null || row.executor.kind !== 'worker') {
        return
      }
      const at = this.now()
      for (const older of this.rows.workers(row.assignmentId)) {
        if (
          older.attempt < row.attempt &&
          older.hostId === worker.hostId &&
          older.paneKey === worker.paneKey &&
          older.state === 'stopping'
        ) {
          this.rows.settleWorker(
            older,
            ['stopping'],
            { state: 'stopped', reason: `taken over by attempt ${row.attempt}` },
            at
          )
        }
      }
      this.rows.linkWorker(
        {
          assignmentId: row.assignmentId,
          attempt: row.attempt,
          hostId: worker.hostId,
          paneKey: worker.paneKey,
          kind: worker.sessionId === null ? 'terminal' : 'structured',
          sessionId: worker.sessionId,
          worktreeId: worker.worktreeId,
          launchHandle: launch.launchHandle,
          launcherSessionId: launch.launcherSessionId,
          launchProof: launch.launchProof,
          claimToken: null,
          ptyId: null,
          agent: worker.agent,
          state: row.state === 'open' ? 'live' : 'stopping',
          reason: row.state === 'open' ? null : 'launched after cancellation',
          stopAttempts: 0,
          linkedAt: at
        },
        at
      )
    })
  }

  /** A worker's pane or session was seen to end; its attempt waits for a retry, not a guess. */
  workerGone(hostId: string, match: { paneKey?: string; launchHandle?: string }): number {
    return this.rows.write(() => {
      let gone = 0
      for (const link of this.rows.workersInStates(['live', 'unverifiable'], 500)) {
        const same =
          link.hostId === hostId &&
          ((match.paneKey !== undefined && link.paneKey === match.paneKey) ||
            (match.launchHandle !== undefined && link.launchHandle === match.launchHandle))
        if (
          same &&
          this.rows.settleWorker(
            link,
            ['live', 'unverifiable'],
            { state: 'disconnected', reason: 'exited' },
            this.now()
          )
        ) {
          gone += 1
        }
      }
      return gone
    })
  }

  /**
   * Has each new worker's host claim it for its attempt. The host accepts only the caller that
   * launched it, shortly after the launch, and pins the process it proves; until then a worker is
   * neither read nor stopped. A launch the host hasn't recorded yet, or a host that couldn't be
   * reached, is asked again next pass.
   */
  async claimWorkers(limit = RECONCILE_BATCH): Promise<void> {
    const unclaimed = this.rows
      .workersInStates(['live', 'unverifiable', 'stopping'], limit * 5)
      // a claim the host refused for good is not asked again; a stop still is, to fail closed
      .filter(
        (link) =>
          link.claimToken === null &&
          !(link.state === 'unverifiable' && link.reason?.startsWith('claim-') === true)
      )
      .slice(0, limit)
    for (const link of unclaimed) {
      const answer: { claim: string; ptyId: string | null } | { refused: string } =
        this.deps.workers === undefined
          ? { refused: 'no-worker-control' }
          : await this.deps.workers.claim(link).catch((error: unknown) => ({
              refused: error instanceof Error ? error.message.slice(0, 120) : 'claim failed'
            }))
      this.rows.write(() => {
        const at = this.now()
        if ('claim' in answer) {
          this.rows.saveClaim(link, answer.claim, answer.ptyId, at)
          return
        }
        const unreachable = answer.refused === 'host-unreachable'
        if (
          (answer.refused === 'not-launched-by-caller' ||
            (unreachable && link.state !== 'stopping')) &&
          at - link.linkedAt < CLAIM_WINDOW_MS
        ) {
          return
        }
        const reason = `claim-${answer.refused}`
        if (link.state === 'stopping') {
          const outcome = unreachable ? 'failed' : 'refused'
          this.rows.settleWorkerStop(link, outcome, reason, WORKER_STOP_ATTEMPTS, at)
        } else {
          this.rows.settleWorker(
            link,
            ['live', 'unverifiable'],
            { state: 'unverifiable', reason },
            at
          )
        }
      })
    }
  }

  /**
   * Asks each worker's host what it can prove: exited links become disconnected, ones it can't
   * tell apart from live become unverifiable, and a terminal proven through its launch handle gets
   * its PTY id pinned. Runs every pass, so a restart reconciles what ended while Quirky was away.
   */
  async probeWorkers(limit = RECONCILE_BATCH): Promise<void> {
    const claimed = this.rows
      .workersInStates(['live', 'unverifiable'], limit * 5)
      .filter((link) => link.claimToken !== null)
      .slice(0, limit)
    for (const link of claimed) {
      const verdict = await this.probe(link)
      this.rows.write(() => {
        const at = this.now()
        if (verdict.state === 'live') {
          this.rows.settleWorker(
            link,
            ['live', 'unverifiable'],
            { state: 'live', ...(verdict.ptyId === null ? {} : { ptyId: verdict.ptyId }) },
            at
          )
        } else {
          this.rows.settleWorker(
            link,
            ['live', 'unverifiable'],
            {
              state: verdict.state === 'exited' ? 'disconnected' : 'unverifiable',
              reason: verdict.reason
            },
            at
          )
        }
      })
    }
  }

  private async probe(link: BotAssignmentWorkerLink): Promise<BotWorkerProbe> {
    if (this.deps.workers === undefined) {
      return { state: 'unverifiable', reason: 'no-worker-control' }
    }
    return this.deps.workers.probe(link).catch((error: unknown): BotWorkerProbe => ({
      state: 'unverifiable',
      reason: error instanceof Error ? error.message.slice(0, 120) : 'probe failed'
    }))
  }

  /** Stops retired workers by exact identity; a refusal is final and left for you to act on. */
  async stopWorkers(limit = RECONCILE_BATCH): Promise<void> {
    const claimed = this.rows
      .workersInStates(['stopping'], limit * 5)
      .filter((link) => link.claimToken !== null)
      .slice(0, limit)
    for (const link of claimed) {
      let outcome: 'stopped' | 'refused' | 'failed' = 'failed'
      let reason: string | null = null
      if (this.deps.workers === undefined) {
        outcome = 'refused'
        reason = 'no-worker-control'
      } else {
        try {
          const stopped = await this.deps.workers.stop(link)
          outcome = stopped.state === 'refused' ? 'refused' : 'stopped'
          reason = stopped.state === 'stopped' ? null : stopped.reason
        } catch (error) {
          reason = error instanceof Error ? error.message.slice(0, 120) : 'stop failed'
        }
      }
      this.rows.write(() =>
        this.rows.settleWorkerStop(link, outcome, reason, WORKER_STOP_ATTEMPTS, this.now())
      )
    }
  }

  /**
   * Gives an open assignment a fresh attempt: the old attempt's workers are stopped, its unsent
   * opening wake is withdrawn, its result no longer counts, and a late report from it is refused,
   * so two workers never both finish.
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
      if (!this.rows.update(row, { attempt: row.attempt + 1, pastHeads: [] }, at)) {
        refuseAssignment('stale-revision', 'It changed; read it again and retry.')
      }
      this.rows.supersedeResults(row.assignmentId)
      this.rows.moveWorkers(
        row.assignmentId,
        ['live', 'unverifiable'],
        'stopping',
        at,
        row.attempt + 1
      )
      const retired = openingWake(row)
      this.rows.settleWake(retired, 'dropped')
      this.deps.deliveries.cancelWaiting(
        row.botId,
        'assignment-retried',
        ({ occurrenceKey }) => occurrenceKey === retired.occurrenceKey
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
   * no new child can open under them. A deleted bot's own workers are left running.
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
        // the delete dialog promises that a deleted bot's workers keep running
        if ((this.deps.bots.getBot(open.botId)?.deletedAt ?? null) === null) {
          this.rows.moveWorkers(open.assignmentId, ['live', 'unverifiable'], 'stopping', at)
        }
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

  private markDelegationUnconfirmed(
    rows: readonly BotAssignmentRow[],
    itemIds: readonly string[]
  ): void {
    const unconfirmed = new Set(itemIds)
    this.rows.write(() => {
      for (const { assignmentId, itemId, botId } of rows) {
        const current = this.rows.get(assignmentId)
        if (!unconfirmed.has(itemId) || current?.state !== 'canceled') {
          continue
        }
        this.rows.update(current, { delegationStop: 'unconfirmed' }, this.now())
        this.deps.log?.(botId, { event: 'assignment-stop-unconfirmed', assignmentId })
      }
    })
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

  /**
   * Takes delegation back from settled native research chats first, then closes the settled items
   * and sends the wakes a settlement owes; a crash here is redone later. A revocation that fails
   * leaves its chat unavailable and is logged, and the settlement still goes on. A canceled item
   * whose running turn wasn't proven stopped, by a failed revoke too, says so on its assignment.
   */
  protected async afterSettled(
    rows: readonly BotAssignmentRow[],
    outcome: 'done' | 'canceled',
    note: string
  ): Promise<void> {
    const native = rows.filter(({ executor }) => executor.kind === 'native')
    if (native.length > 0) {
      const revoked = await this.deps
        .revokeDelegation?.(
          native.map(({ botId, itemId }) => ({ botId, itemId })),
          outcome
        )
        .catch((error: unknown) => {
          for (const { botId, assignmentId } of native) {
            this.deps.log?.(botId, {
              event: 'assignment-revoke-failed',
              assignmentId,
              error: String(error)
            })
          }
          return { unconfirmedItemIds: native.map(({ itemId }) => itemId) }
        })
      if (outcome === 'canceled' && revoked) {
        this.markDelegationUnconfirmed(native, revoked.unconfirmedItemIds)
      }
    }
    for (const row of rows) {
      await this.deps.closeItem?.(row.itemId, outcome, note)
    }
    await this.sendWakes()
  }

  /**
   * One upkeep pass: cancels what lost its item or ran past its deadline, sends owed wakes, stops
   * retired workers, and closes items a crash left open after their assignment settled.
   */
  async reconcile(): Promise<void> {
    for (const { assignmentId, itemId } of this.rows.openWithCanceledItems()) {
      if (this.rows.get(assignmentId)?.state === 'open') {
        const reason = this.deps.bots.getItem(itemId)?.closeNote ?? 'Item canceled'
        await this.cancelAssignment({ kind: 'owner' }, assignmentId, reason)
      }
    }
    for (const late of this.rows.openPastDeadline(this.now())) {
      const current = this.rows.get(late.assignmentId)
      if (current?.state === 'open') {
        await this.cancelAssignment({ kind: 'owner' }, current.assignmentId, 'deadline passed')
      }
    }
    await this.sendWakes()
    this.deps.armDeadline?.(this.rows.nextOpenDeadline())
    await this.claimWorkers()
    await this.stopWorkers()
    await this.probeWorkers()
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
