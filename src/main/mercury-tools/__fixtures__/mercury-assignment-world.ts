// One host's bots, their assignment tree and the bots' real gate, so the Mercury assignment tools
// run exactly the verbs and store checks a bot chat reaches. The lead carries the root; a fixer
// implements, a reviewer reviews and a shepherd monitors the fixer's PR.

import type { BotDefinition } from '../../../shared/bots/bot-types'
import { createGateHarness } from '../../avatar/avatar-gate.test-fixture'
import { BotAssignments } from '../../bots/bot-assignment-outcomes'
import { childAssignmentId } from '../../bots/bot-assignment-rules'
import type { BotAssignmentRow } from '../../bots/bot-assignment-store'
import { runBotAssignmentVerb } from '../../bots/bot-assignment-verbs'
import { BotDatabase } from '../../bots/bot-database'
import { BotDeliveryStore } from '../../bots/bot-delivery-store'
import { botSessionRole } from '../../bots/bot-session-role'
import { BotStore } from '../../bots/bot-store'
import type { MercuryUnattendedOrigin } from '../../mercury/mercury-dispatch-origins'
import { mercuryAssignmentTools } from '../mercury-assignment-tools'
import { MercuryToolTurns } from '../mercury-tool-turns'

export const PR_URL = 'https://github.com/acme/app/pull/7'
export const FIRST = 'a1a1a1a1a1a1a1a1'
export const SECOND = 'b2b2b2b2b2b2b2b2'
export const BUDGET = 'usd-micros:50000000'
export const ASSIGNMENT_BOTS = ['lead', 'fixer', 'reviewer', 'shepherd', 'other'] as const

function bot(id: string): BotDefinition {
  return {
    id,
    name: id,
    instructions: 'Fixture bot; the loopback model answers.',
    channels: ['home'],
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  }
}

export type AssignmentTree = {
  root: BotAssignmentRow
  fix: BotAssignmentRow
  review: BotAssignmentRow
  watch: BotAssignmentRow
}

export function mercuryAssignmentWorld(clock: { now: number } = { now: Date.now() }) {
  const now = () => clock.now
  const database = new BotDatabase(':memory:')
  const store = new BotStore(database, now)
  const assignments = new BotAssignments({
    database,
    bots: store,
    deliveries: new BotDeliveryStore(database, now),
    now
  })
  for (const id of ASSIGNMENT_BOTS) {
    store.saveBot(bot(id))
  }
  const turns = new MercuryToolTurns()
  const { gate } = createGateHarness(null, {
    bots: {
      roleOf: (sessionId) => botSessionRole({ store }, sessionId),
      isRunnable: (botId) => store.getBot(botId)?.paused === false,
      botName: (botId) => botId,
      ownsTarget: () => false,
      touchTarget: () => {},
      run: (verb, args, role) => runBotAssignmentVerb(verb, args, role, assignments)
    }
  })
  const tools = mercuryAssignmentTools({
    gate,
    assignments: assignments.rows,
    turnOrigin: (caller) => turns.originOf(caller.sessionId, caller.turnId),
    now
  })

  /** A bot's own chat on `row`'s item, as the session the gate knows it by. */
  function chatOn(botId: string, row: BotAssignmentRow, sessionId = `${botId}-chat`): string {
    store.saveChat({
      id: `bchat-${sessionId}`,
      botId,
      kind: 'avatar',
      title: row.title,
      sessionId,
      tabId: null,
      itemId: row.itemId,
      createdAt: clock.now,
      lastActiveAt: clock.now
    })
    return sessionId
  }

  /** The mark Quirky gives a wake it sends for `row` now: carrier, assignment, attempt, budget. */
  function wake(row: BotAssignmentRow): MercuryUnattendedOrigin {
    return {
      kind: 'unattended',
      actor: `bot:${row.botId}`,
      reason: 'assignment',
      assignmentId: row.assignmentId,
      budgetRef: row.budgetRef,
      attempt: assignments.require(row.assignmentId).attempt
    }
  }

  /** Lead's root, the fixer's implementation, and an independent review and monitor of it. */
  function tree(key = 'root', deadlineAt?: number): AssignmentTree {
    const rootId = `basg_${key}`
    assignments.open({
      assignmentId: rootId,
      botId: 'lead',
      title: 'Fix the login loop',
      workstreamId: null,
      parentAssignmentId: null,
      acceptance: ['Fix independently reviewed', 'PR checks green'],
      budgetRef: BUDGET,
      ...(deadlineAt === undefined ? {} : { deadlineAt })
    })
    const root = assignments.require(rootId)
    const lead = { kind: 'bot', botId: 'lead' } as const
    const delegate = (
      childKey: string,
      kind: 'implement' | 'review' | 'monitor',
      botId: string,
      reviewOf?: string
    ) =>
      assignments.delegate(lead, rootId, {
        assignmentId: childAssignmentId(rootId, childKey),
        botId,
        title: childKey,
        kind,
        executor: { kind: 'bot', botId },
        acceptance: [],
        ...(reviewOf === undefined ? {} : { reviewOf })
      })
    const fix = delegate('fix', 'implement', 'fixer')
    return {
      root,
      fix,
      review: delegate('review', 'review', 'reviewer', fix.assignmentId),
      watch: delegate('watch', 'monitor', 'shepherd', fix.assignmentId)
    }
  }

  return { clock, database, store, assignments, turns, gate, tools, chatOn, wake, tree }
}

export type MercuryAssignmentWorld = ReturnType<typeof mercuryAssignmentWorld>
