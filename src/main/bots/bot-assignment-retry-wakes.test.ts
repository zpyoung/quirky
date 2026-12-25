import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BotAssignments } from './bot-assignment-outcomes'
import { BotDatabase } from './bot-database'
import { BOT_DELIVERY_PENDING_MAX, BotDeliveryStore } from './bot-delivery-store'
import { BotStore } from './bot-store'

const OWNER = { kind: 'owner' } as const

let root: string
let database: BotDatabase
let deliveries: BotDeliveryStore
let assignments: BotAssignments

function openFix(): void {
  assignments.open({
    assignmentId: 'basg_fix',
    botId: 'fixer',
    title: 'Fix the login loop',
    workstreamId: null,
    parentAssignmentId: null,
    acceptance: []
  })
}

function waiting(): string[] {
  return deliveries.list('fixer', ['ready', 'retry']).map(({ occurrenceKey }) => occurrenceKey)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-bot-retry-wakes-'))
  database = new BotDatabase(root)
  const bots = new BotStore(database)
  bots.saveBot({
    id: 'fixer',
    name: 'fixer',
    instructions: 'Fixture bot; no model runs.',
    channels: ['home'],
    schedule: null,
    template: null,
    model: null,
    paused: true,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  })
  deliveries = new BotDeliveryStore(database)
  assignments = new BotAssignments({ database, bots, deliveries })
})

afterEach(async () => {
  database.close()
  await rm(root, { recursive: true, force: true })
})

describe('retrying an assignment whose opening wake was never sent', () => {
  it('withdraws the old attempt’s opening delivery and keeps the assignment’s other wakes', async () => {
    openFix()
    assignments.notifySubject(assignments.require('basg_fix'), 'head', 'the commit moved')
    await assignments.sendWakes()
    expect(waiting().sort()).toEqual(['assignment:basg_fix:a1', 'assignment:basg_fix:head'])

    await assignments.retry(OWNER, 'basg_fix')

    expect(waiting().sort()).toEqual(['assignment:basg_fix:a2', 'assignment:basg_fix:head'])
    expect(deliveries.byOccurrence('fixer', 'assignment:basg_fix:a1')).toMatchObject({
      state: 'cancelled',
      reason: 'assignment-retried'
    })
  })

  it('never takes in an old opening wake that a full delivery queue held back', async () => {
    for (let index = 0; index < BOT_DELIVERY_PENDING_MAX; index += 1) {
      deliveries.intake({
        botId: 'fixer',
        occurrenceKey: `filler:${index}`,
        source: 'avatar',
        trigger: { botId: 'fixer', kind: 'avatar', title: 'Filler', askedBy: 'owner', text: '' }
      })
    }
    openFix()
    expect(waiting()).not.toContain('assignment:basg_fix:a1')

    await assignments.retry(OWNER, 'basg_fix')
    deliveries.cancelWaiting('fixer', 'drained', () => true)
    await assignments.sendWakes()

    expect(waiting()).toEqual(['assignment:basg_fix:a2'])
  })
})
