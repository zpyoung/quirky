import {
  BOT_ASSIGNMENT_ACCEPTANCE_MAX,
  BOT_ASSIGNMENT_TITLE_MAX,
  type BotAssignmentExecutor
} from '../../shared/bots/bot-assignment-types'
import type { BotAsker } from '../../shared/bots/bot-types'
import type { BotWorkerProbe, BotWorkerStopOutcome } from '../../shared/bots/bot-worker-control'
import {
  MercuryAssignmentConflict,
  type MercuryAssignmentInput,
  type MercuryAssignmentRecord
} from '../mercury-tools/mercury-assignment-port'
import { openingWake } from './bot-assignment-briefs'
import {
  assertIndependentReviewer,
  assignmentTerms,
  refuseAssignment,
  type BotAssignmentLineage
} from './bot-assignment-rules'
import {
  BotAssignmentStore,
  stableHash,
  type BotAssignmentRow,
  type BotAssignmentWake,
  type BotAssignmentWorkerLink
} from './bot-assignment-store'
import type { BotDatabase } from './bot-database'
import { deliverBotOccurrence, type BotOccurrenceRuntime } from './bot-delivery-occurrence'
import type { BotDeliveryStore } from './bot-delivery-store'
import type { BotStore } from './bot-store'

const RECONCILE_BATCH = 20

/** Who is asking: you, the Avatar acting on a proposal you approved, or a bot's own session. */
export type BotAssignmentCaller = { kind: 'owner' } | { kind: 'bot'; botId: string }

/**
 * Claims, reads and stops a worker on the host that runs it. The host decides what a claim names;
 * this side only keeps the opaque token, so it can never point a stop at another process.
 */
export type BotAssignmentWorkerControl = {
  claim(
    link: BotAssignmentWorkerLink
  ): Promise<{ claim: string; ptyId: string | null } | { refused: string }>
  probe(link: BotAssignmentWorkerLink): Promise<BotWorkerProbe>
  stop(link: BotAssignmentWorkerLink): Promise<BotWorkerStopOutcome>
}

export type BotAssignmentsDeps = {
  database: BotDatabase
  bots: BotStore
  deliveries: BotDeliveryStore
  now?: () => number
  /** Closes an assignment's item with its journal line; idempotent, so a replay closes nothing. */
  closeItem?: (itemId: string, outcome: 'done' | 'canceled', note: string) => Promise<unknown>
  /** Without it every worker reads as unverifiable and nothing is stopped for you. */
  workers?: BotAssignmentWorkerControl
  /** Asks the scheduler for a pass soon, because a wake was taken in. */
  kick?: () => void
  /** The bot runtime that sends a wake at once after taking it in; without it wakes wait a pass. */
  occurrences?: BotOccurrenceRuntime
  log?: (botId: string, body: Record<string, unknown>) => void
  /**
   * Takes Mercury's delegation back from the chats on these native research items at once, while
   * they are attached; their next bind leaves it out anyway. On a cancel it also stops what those
   * chats still run, and names the items whose stop it couldn't confirm.
   */
  revokeDelegation?: (
    items: readonly { botId: string; itemId: string }[],
    outcome: 'done' | 'canceled'
  ) => Promise<{ unconfirmedItemIds: readonly string[] } | void>
  /** Asks for an upkeep pass at the soonest open deadline, or for none when null. */
  armDeadline?: (at: number | null) => void
}

function askerFor(owner: string): BotAsker {
  return owner === 'owner' ? 'owner' : 'avatar'
}

function normalizedInput(input: MercuryAssignmentInput): unknown {
  return {
    assignmentId: input.assignmentId,
    botId: input.botId,
    title: input.title.trim(),
    workstreamId: input.workstreamId,
    parentAssignmentId: input.parentAssignmentId,
    acceptance: input.acceptance.map((line) => line.trim()),
    owner: input.owner ?? null,
    permittedActions: input.permittedActions ?? null,
    deadlineAt: input.deadlineAt ?? null,
    budgetRef: input.budgetRef ?? null,
    kind: input.kind ?? 'task',
    executor: input.executor ?? { kind: 'bot', botId: input.botId },
    reviewOf: input.reviewOf ?? null
  }
}

function lineageOf(row: BotAssignmentRow): BotAssignmentLineage {
  return {
    assignmentId: row.assignmentId,
    botId: row.botId,
    executor: row.executor,
    permittedActions: row.permittedActions,
    deadlineAt: row.deadlineAt,
    budgetRef: row.budgetRef,
    depth: row.depth,
    state: row.state
  }
}

export function assignmentRecord(row: BotAssignmentRow): MercuryAssignmentRecord {
  return {
    assignmentId: row.assignmentId,
    botId: row.botId,
    title: row.title,
    workstreamId: row.workstreamId,
    parentAssignmentId: row.parentAssignmentId,
    acceptance: row.acceptance,
    owner: row.owner,
    permittedActions: row.permittedActions,
    deadlineAt: row.deadlineAt,
    budgetRef: row.budgetRef,
    kind: row.kind,
    executor: row.executor,
    reviewOf: row.reviewOf,
    itemId: row.itemId,
    state: row.state,
    createdAt: row.createdAt
  }
}

/**
 * Durable bot assignments. Every change and the wakes it owes are one write in `bots.db`; the
 * wakes then go out through the bot delivery rows, so a restart resends nothing twice and loses
 * nothing. This is the store behind the Avatar's `bot_assign` proposals, through its port.
 */
export class BotAssignmentCore {
  readonly rows: BotAssignmentStore
  protected readonly now: () => number

  constructor(protected readonly deps: BotAssignmentsDeps) {
    this.rows = new BotAssignmentStore(deps.database)
    this.now = deps.now ?? Date.now
  }

  open(input: MercuryAssignmentInput): MercuryAssignmentRecord {
    return assignmentRecord(this.openRow(input))
  }

  get(assignmentId: string): MercuryAssignmentRecord | null {
    const row = this.rows.get(assignmentId)
    return row === null ? null : assignmentRecord(row)
  }

  /** Opens an assignment with its item and first wake in one write; a replay returns it as is. */
  openRow(input: MercuryAssignmentInput): BotAssignmentRow {
    const row = this.writeOpen(input)
    this.flushWakes()
    this.deps.armDeadline?.(this.rows.nextOpenDeadline())
    return row
  }

  private writeOpen(input: MercuryAssignmentInput): BotAssignmentRow {
    const inputHash = stableHash(normalizedInput(input))
    const title = input.title.trim()
    if (title.length === 0 || title.length > BOT_ASSIGNMENT_TITLE_MAX) {
      refuseAssignment('conflict', 'An assignment needs a title of at most 200 characters.')
    }
    if (input.acceptance.length > BOT_ASSIGNMENT_ACCEPTANCE_MAX) {
      refuseAssignment('conflict', 'An assignment lists at most 12 acceptance criteria.')
    }
    return this.rows.write(() => {
      const prior = this.rows.get(input.assignmentId)
      if (prior !== null) {
        if (prior.inputHash !== inputHash) {
          throw new MercuryAssignmentConflict(input.assignmentId)
        }
        return prior
      }
      const executor: BotAssignmentExecutor = input.executor ?? {
        kind: 'bot',
        botId: input.botId
      }
      const parent =
        input.parentAssignmentId === null ? null : this.rows.get(input.parentAssignmentId)
      if (input.parentAssignmentId !== null && parent === null) {
        refuseAssignment('not-found', `Assignment ${input.parentAssignmentId} does not exist.`)
      }
      this.assertCarrier(input.botId, executor, parent)
      const lineage = parent === null ? [] : this.lineage(parent)
      const openSiblings =
        parent === null
          ? 0
          : this.rows.children(parent.assignmentId).filter(({ state }) => state !== 'canceled')
              .length
      const assignmentTermsResult = assignmentTerms(
        {
          assignmentId: input.assignmentId,
          botId: input.botId,
          executor,
          permittedActions: input.permittedActions,
          deadlineAt: input.deadlineAt,
          budgetRef: input.budgetRef
        },
        lineage,
        openSiblings
      )
      const reviewOf = this.checkSubject(input, executor, parent)
      const at = this.now()
      const owner = input.owner ?? (parent === null ? 'owner' : `bot:${parent.botId}`)
      const item = this.deps.bots.openItem({
        botId: input.botId,
        title,
        askedBy: askerFor(owner),
        status: 'planned',
        chatId: null
      })
      const row: BotAssignmentRow = {
        assignmentId: input.assignmentId,
        botId: input.botId,
        itemId: item.id,
        title,
        kind: input.kind ?? 'task',
        executor,
        owner,
        workstreamId: input.workstreamId ?? parent?.workstreamId ?? null,
        parentAssignmentId: parent?.assignmentId ?? null,
        rootAssignmentId: parent?.rootAssignmentId ?? input.assignmentId,
        depth: assignmentTermsResult.depth,
        acceptance: input.acceptance.map((line) => line.trim()),
        permittedActions: assignmentTermsResult.permittedActions,
        deadlineAt: assignmentTermsResult.deadlineAt,
        budgetRef: assignmentTermsResult.budgetRef,
        reviewOf,
        createdAt: at,
        headSha: null,
        pastHeads: [],
        cancelReason: null,
        delegationStop: null,
        state: 'open',
        revision: 1,
        attempt: 1,
        inputHash,
        updatedAt: at
      }
      this.rows.insert(row, at)
      this.deps.bots.addActivity(item.id, 'note', `Assignment ${row.assignmentId} opened`)
      this.rows.owe(openingWake(row), at)
      return row
    })
  }

  /** Opens a child of an assignment the calling bot carries, under a key it names. */
  delegate(
    caller: BotAssignmentCaller,
    parentAssignmentId: string,
    input: Omit<MercuryAssignmentInput, 'parentAssignmentId' | 'workstreamId'> & {
      workstreamId?: string | null
    }
  ): BotAssignmentRow {
    const parent = this.require(parentAssignmentId)
    this.assertCaller(caller, parent)
    return this.openRow({
      ...input,
      workstreamId: input.workstreamId ?? parent.workstreamId,
      parentAssignmentId
    })
  }

  require(assignmentId: string): BotAssignmentRow {
    const row = this.rows.get(assignmentId)
    if (row === null) {
      refuseAssignment('not-found', `Assignment ${assignmentId} does not exist.`)
    }
    return row
  }

  /** The bot carrying an assignment, or one carrying an ancestor, or you. */
  assertCaller(caller: BotAssignmentCaller, row: BotAssignmentRow, ancestors = false): void {
    if (caller.kind === 'owner' || caller.botId === row.botId) {
      return
    }
    if (ancestors && this.lineage(row).some((ancestor) => ancestor.botId === caller.botId)) {
      return
    }
    refuseAssignment('not-yours', `Assignment ${row.assignmentId} is not one of yours.`)
  }

  private assertCarrier(
    botId: string,
    executor: BotAssignmentExecutor,
    parent: BotAssignmentRow | null
  ): void {
    const bot = this.deps.bots.getBot(botId)
    if (bot === null || bot.deletedAt !== null) {
      refuseAssignment('not-found', 'That bot no longer exists.')
    }
    if (executor.kind === 'bot' && executor.botId !== botId) {
      refuseAssignment('conflict', 'A bot assignment sits on the item of the bot that carries it.')
    }
    if (executor.kind !== 'bot' && parent?.botId !== botId) {
      refuseAssignment(
        'not-yours',
        'Workers and native research run under the bot that carries the parent assignment.'
      )
    }
  }

  private checkSubject(
    input: MercuryAssignmentInput,
    executor: BotAssignmentExecutor,
    parent: BotAssignmentRow | null
  ): string | null {
    const reviewOf = input.reviewOf ?? null
    const kind = input.kind ?? 'task'
    if (reviewOf === null) {
      if (kind === 'review' || kind === 'monitor') {
        refuseAssignment('conflict', `A ${kind} assignment names the assignment it judges.`)
      }
      return null
    }
    if (kind !== 'review' && kind !== 'monitor') {
      refuseAssignment('conflict', 'Only a review or monitor assignment judges another one.')
    }
    const subject = this.require(reviewOf)
    if (parent === null || subject.rootAssignmentId !== parent.rootAssignmentId) {
      refuseAssignment('not-yours', 'A review judges work in the same assignment tree.')
    }
    if (kind === 'review') {
      assertIndependentReviewer(this.carrier(subject), {
        assignmentId: input.assignmentId,
        botId: input.botId,
        executor,
        sessions: []
      })
    }
    return reviewOf
  }

  carrier(row: BotAssignmentRow): {
    assignmentId: string
    botId: string
    executor: BotAssignmentExecutor
    sessions: string[]
  } {
    return {
      assignmentId: row.assignmentId,
      botId: row.botId,
      executor: row.executor,
      sessions: this.rows.workers(row.assignmentId).flatMap((link) => link.sessionId ?? [])
    }
  }

  /** Ancestors, nearest first; a corrupt loop in stored rows ends the walk instead of hanging. */
  lineage(row: BotAssignmentRow): BotAssignmentLineage[] {
    const lineage: BotAssignmentLineage[] = [lineageOf(row)]
    const seen = new Set([row.assignmentId])
    let next = row.parentAssignmentId
    while (next !== null && !seen.has(next)) {
      seen.add(next)
      const ancestor = this.rows.get(next)
      if (ancestor === null) {
        break
      }
      lineage.push(lineageOf(ancestor))
      next = ancestor.parentAssignmentId
    }
    return lineage
  }

  /**
   * Takes owed wakes in as durable bot deliveries, each wake settled in the write that takes it in,
   * and sends them at once; each occurrence key goes in once, whatever happens.
   */
  flushWakes(limit = RECONCILE_BATCH): number {
    let sent = 0
    for (const wake of this.rows.pendingWakes(limit)) {
      let taken = false
      void deliverBotOccurrence(
        this.occurrences(),
        { occurrenceKey: wake.occurrenceKey, source: 'assignment', trigger: wake.trigger },
        () => (taken = this.rows.settleWake(wake, 'sent'))
      ).catch((error: unknown) => {
        this.deps.log?.(wake.botId, { event: 'assignment-wake-failed', error: String(error) })
      })
      // the intake above ran before the call returned; a key taken in earlier settles here
      if (!taken && this.deps.deliveries.byOccurrence(wake.botId, wake.occurrenceKey) !== null) {
        this.rows.settleWake(wake, 'sent')
      }
      sent += taken ? 1 : 0
    }
    if (sent > 0) {
      this.deps.kick?.()
    }
    return sent
  }

  sendWakes(limit = RECONCILE_BATCH): Promise<number> {
    return Promise.resolve(this.flushWakes(limit))
  }

  private occurrences(): BotOccurrenceRuntime {
    return (
      this.deps.occurrences ?? {
        deliveries: this.deps.deliveries,
        store: this.deps.bots,
        isRunnable: () => false,
        flushSome: async () => 0,
        logUpdate: (botId, body) => this.deps.log?.(botId, body)
      }
    )
  }

  owe(wake: BotAssignmentWake): void {
    this.rows.owe(wake, this.now())
  }
}
