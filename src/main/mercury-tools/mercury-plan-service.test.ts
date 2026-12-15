import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations-types'
import type { BotDefinition, BotItem } from '../../shared/bots/bot-types'
import type { AvatarFloorHoldInput, AvatarFloorOutcome } from '../avatar/avatar-floor-hold'
import {
  mercuryAutomationOperations,
  type MercuryAutomationPort
} from './mercury-automation-resource'
import {
  mercuryBotEditingOperations,
  type MercuryBotEditingPort
} from './mercury-bot-editing-resource'
import {
  MercuryAssignmentConflict,
  type MercuryAssignmentPort,
  type MercuryAssignmentRecord
} from './mercury-assignment-port'
import { MercuryPlanService } from './mercury-plan-service'
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import { MercuryToolRefusal, type MercuryToolCaller } from './mercury-tool-contract'

const AVATAR: MercuryToolCaller = {
  role: 'avatar',
  slot: { quirkyProfileId: 'qp', role: 'avatar' },
  profileKey: 'avatar-profile',
  sessionId: 'avatar-chat',
  mercurySessionId: 'mercury-session',
  turnId: 'turn-1',
  origin: 'interactive',
  scope: 'propose'
}

const TRIAGE = {
  title: 'Set up issue triage for this repository',
  items: [
    {
      key: 'bot',
      operation: 'bot_create',
      args: { name: 'Triage', instructions: 'Label new issues and ask for repro steps.' }
    },
    {
      key: 'automation',
      operation: 'automation_create',
      args: {
        name: 'Triage digest',
        prompt: 'Summarize newly filed issues for review.',
        rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
        timezone: 'UTC',
        agentId: 'claude'
      }
    },
    {
      key: 'schedule',
      operation: 'bot_schedule',
      args: {
        botId: '@bot',
        schedule: {
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          timezone: 'UTC',
          summary: 'every morning'
        }
      }
    },
    {
      key: 'first-sweep',
      operation: 'bot_assign',
      args: { botId: '@bot', title: 'Sweep open issues once', acceptance: ['every issue labeled'] }
    }
  ]
}

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** The bots, items and launches one Quirky run sees; a restart keeps them, as bots.db would. */
function botWorld() {
  const bots = new Map<string, BotDefinition>()
  const automations = new Map<string, Automation>()
  const items: BotItem[] = []
  const events: string[] = []
  return { bots, automations, items, events }
}

function automationPort(world: ReturnType<typeof botWorld>): MercuryAutomationPort {
  let at = 2_000
  return {
    list: () => [...world.automations.values()],
    create: async (input) => {
      const existing = [...world.automations.values()].find(
        (entry) => entry.creationKey === input.creationKey
      )
      if (existing) {
        return existing
      }
      const id = `auto_${world.automations.size + 1}`
      const created: Automation = {
        id,
        name: input.name,
        prompt: input.prompt,
        precheck: null,
        agentId: input.agentId,
        projectId: 'repo-1',
        executionTargetType: 'local',
        executionTargetId: 'local',
        schedulerOwner: 'local_host_service',
        workspaceMode: input.workspaceMode ?? 'existing',
        workspaceId: input.workspace ?? null,
        baseBranch: input.baseBranch ?? null,
        reuseSession: false,
        timezone: input.timezone ?? 'UTC',
        rrule: input.rrule,
        dtstart: input.dtstart,
        enabled: false,
        nextRunAt: input.dtstart,
        missedRunPolicy: 'run_once_within_grace',
        missedRunGraceMinutes: 60,
        creationKey: input.creationKey,
        createdAt: (at += 1),
        updatedAt: at
      }
      world.automations.set(id, created)
      return created
    },
    update: async (id, updates) => {
      const current = world.automations.get(id)
      if (!current) {
        throw new Error(`Unknown automation ${id}`)
      }
      const next: Automation = { ...current, ...updates, updatedAt: (at += 1) }
      world.automations.set(id, next)
      return next
    },
    remove: async (id) => {
      world.automations.delete(id)
    }
  }
}

function botPort(
  world: ReturnType<typeof botWorld>,
  options: { stopAfterSave?: boolean } = {}
): MercuryBotEditingPort {
  let at = 1_000
  return {
    get: (id) => world.bots.get(id) ?? null,
    list: () => [...world.bots.values()],
    create: async (input) => {
      const bot: BotDefinition = {
        ...input,
        schedule: null,
        template: null,
        model: null,
        paused: false,
        createdAt: (at += 1),
        updatedAt: at,
        deletedAt: null
      }
      world.bots.set(bot.id, bot)
      world.events.push(`created ${bot.name}`)
      if (options.stopAfterSave) {
        // Quirky stops here: the bot is saved but the apply never hears back
        return new Promise<BotDefinition>(() => undefined)
      }
      world.events.push(`home greeting for ${bot.name}`)
      return bot
    },
    remove: async (id) => {
      const bot = world.bots.get(id)
      if (!bot) {
        return null
      }
      const deleted = { ...bot, deletedAt: (at += 1) }
      world.bots.set(id, deleted)
      return deleted
    },
    proposeSchedule: (id, schedule, guard) => {
      const bot = world.bots.get(id)
      if (!bot) {
        return null
      }
      guard(bot)
      const next: BotDefinition = {
        ...bot,
        schedule: schedule === null ? null : { ...schedule, confirmedAt: null, nextRunAt: null },
        updatedAt: (at += 1)
      }
      world.bots.set(id, next)
      return next
    },
    // the port as bot_assign sees it; bots.db's BotAssignments is the production one
    assignments: fixtureAssignments(world, () => (at += 1))
  }
}

type Held = { input: AvatarFloorHoldInput; answer: (outcome: AvatarFloorOutcome) => void }

function services(dbPath: string, automations: MercuryAutomationPort, bots: MercuryBotEditingPort) {
  const held: Held[] = []
  const store = new MercuryProposalStore(dbPath)
  const hold = (input: AvatarFloorHoldInput, signal: AbortSignal) =>
    new Promise<AvatarFloorOutcome>((resolve) => {
      held.push({ input, answer: resolve })
      signal.addEventListener('abort', () => resolve('timed-out'))
    })
  const proposals = new MercuryProposalService({
    store,
    operations: [...mercuryBotEditingOperations(bots), ...mercuryAutomationOperations(automations)],
    hold,
    actorPermitted: () => true
  })
  const plans = new MercuryPlanService({ store, proposals, hold })
  return { store, proposals, plans, held }
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'mercury-plans-'))
  roots.push(root)
  return { root, dbPath: join(root, 'proposals.db'), world: botWorld() }
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 20; tick += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

describe('Mercury plans', () => {
  it('sets up a triage bot, paused automation and disabled schedule; an interruption after the bot is created resumes with no duplicate and nothing launched', async () => {
    const { dbPath, world } = await setup()
    const first = services(dbPath, automationPort(world), botPort(world, { stopAfterSave: true }))
    const plan = await first.plans.propose(AVATAR, TRIAGE)
    expect(plan.items.map((item) => item.proposal?.status)).toEqual([
      'pending',
      'pending',
      'pending',
      'pending'
    ])
    expect(first.held).toHaveLength(1)
    expect(first.held[0]?.input.requestKey).toBe(`mercury-${plan.planId}`)
    expect(first.held[0]?.input.verified?.display.join('\n')).toContain(
      'would run every morning once you confirm it in Bot settings'
    )

    // approved from the phone; Quirky stops while the bot is being created
    void first.plans.decide(plan.planId, plan.digest, 'approve', 'phone')
    await settle()
    expect(first.store.plan(plan.planId)?.status).toBe('applying')
    expect(first.store.get(plan.items[0]?.proposal?.proposalId ?? '')?.status).toBe('approving')
    first.plans.close()
    first.proposals.close()
    first.store.close()

    // the next run resumes the plan from the same database
    const second = services(dbPath, automationPort(world), botPort(world))
    await second.plans.resume()
    const resumed = second.plans.read(plan.planId)
    expect(resumed?.status).toBe('applied')
    expect(resumed?.items.map((item) => item.proposal?.status)).toEqual([
      'applied',
      'applied',
      'applied',
      'applied'
    ])
    expect([...world.bots.values()].map((bot) => bot.name)).toEqual(['Triage'])
    expect(world.events).toEqual(['created Triage'])
    const [bot] = world.bots.values()
    expect(bot?.schedule).toEqual({
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      timezone: 'UTC',
      summary: 'every morning',
      confirmedAt: null,
      nextRunAt: null
    })
    expect(world.items).toHaveLength(1)
    expect(world.items[0]).toMatchObject({ status: 'planned', chatId: null, askedBy: 'avatar' })
    expect(
      [...world.automations.values()].filter((entry) => entry.name === 'Triage digest')
    ).toHaveLength(1)
    expect(
      second.store.auditFor(plan.items[0]?.proposal?.proposalId ?? '').map((e) => e.event)
    ).toContain('recovered')

    // resuming again, or answering the old card again, changes nothing
    await second.plans.resume()
    expect(await second.plans.decide(plan.planId, plan.digest, 'approve', 'desktop')).toEqual({
      state: 'already-decided',
      status: 'applied'
    })
    expect(world.bots.size).toBe(1)
    expect(world.items).toHaveLength(1)
  })

  it('skips the dependents of a failed item, keeps unrelated edits, and lets one item be retried or restored', async () => {
    const { dbPath, world } = await setup()
    const h = services(dbPath, automationPort(world), botPort(world))
    const plan = await h.plans.propose(AVATAR, TRIAGE)
    // the owner creates the planned automation key by hand before approving, so that item goes stale
    const plannedAutoKey = plan.items[1]?.proposal?.target.id ?? ''
    world.automations.set('auto_hand', {
      id: 'auto_hand',
      name: 'By hand',
      prompt: 'Custom prompt',
      precheck: null,
      agentId: 'claude',
      projectId: 'repo-1',
      executionTargetType: 'local',
      executionTargetId: 'local',
      schedulerOwner: 'local_host_service',
      workspaceMode: 'existing',
      workspaceId: null,
      baseBranch: null,
      reuseSession: false,
      timezone: 'UTC',
      rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
      dtstart: 1,
      enabled: false,
      nextRunAt: 1,
      missedRunPolicy: 'run_once_within_grace',
      missedRunGraceMinutes: 60,
      creationKey: plannedAutoKey,
      createdAt: 1,
      updatedAt: 1
    })
    await h.plans.decide(plan.planId, plan.digest, 'approve', 'desktop')
    const applied = h.plans.read(plan.planId)
    expect(applied?.status).toBe('partial')
    expect(applied?.items.map((item) => [item.key, item.proposal?.status])).toEqual([
      ['bot', 'applied'],
      ['automation', 'stale'],
      ['schedule', 'applied'],
      ['first-sweep', 'applied']
    ])
    expect(world.automations.get('auto_hand')?.name).toBe('By hand')

    // restoring just the schedule leaves the bot and its assignment alone
    const scheduleId = applied?.items[2]?.proposal?.proposalId ?? ''
    const restore = await h.proposals.restore(AVATAR, scheduleId)
    await h.proposals.decide(restore.proposalId, restore.digest, 'approve', 'desktop')
    const [bot] = world.bots.values()
    expect(bot?.schedule).toBeNull()
    expect(bot?.deletedAt).toBeNull()
    expect(world.items[0]?.status).toBe('planned')

    // a plan whose bot is refused skips everything that needs it
    const world2 = botWorld()
    const second = await setup()
    const h2 = services(second.dbPath, automationPort(world2), botPort(world2))
    const blocked = await h2.plans.propose(AVATAR, TRIAGE)
    // something else takes the planned bot id first, so creating the bot comes back stale
    const plannedBotId = blocked.items[0]?.proposal?.target.id ?? ''
    world2.bots.set(plannedBotId, {
      id: plannedBotId,
      name: 'Squatter',
      instructions: 'x',
      channels: [],
      schedule: null,
      template: null,
      model: null,
      paused: false,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null
    })
    await h2.plans.decide(blocked.planId, blocked.digest, 'approve', 'desktop')
    expect(h2.plans.read(blocked.planId)?.items.map((item) => item.proposal?.status)).toEqual([
      'stale',
      'applied',
      'skipped',
      'skipped'
    ])
    const skipped = blocked.items[2]?.proposal?.proposalId ?? ''
    expect(h2.store.get(skipped)?.outcome).toMatchObject({
      reason: 'Skipped because bot did not apply.'
    })
    // retrying a skipped item plans it again against the bot as it is now
    const retried = await h2.proposals.retry(AVATAR, skipped)
    expect(retried.retryOf).toBe(skipped)
    expect(world2.items).toHaveLength(0)
  })

  it('keeps what already exists instead of proposing it again', async () => {
    const { dbPath, world } = await setup()
    const h = services(dbPath, automationPort(world), botPort(world))
    const first = await h.plans.propose(AVATAR, TRIAGE)
    await h.plans.decide(first.planId, first.digest, 'approve', 'desktop')
    const again = await h.plans.propose(AVATAR, {
      title: 'Onboard again',
      items: [
        TRIAGE.items[0],
        TRIAGE.items[1],
        { key: 'later', operation: 'bot_assign', args: { botId: '@bot', title: 'Weekly sweep' } }
      ]
    })
    expect(again.items.map((item) => [item.key, item.kept?.kind ?? null])).toEqual([
      ['bot', 'bot'],
      ['automation', 'automation'],
      ['later', null]
    ])
    expect(again.items[2]?.proposal?.display.join('\n')).toContain('Weekly sweep')
    let code = ''
    try {
      await h.plans.propose(AVATAR, { title: 'Nothing new', items: [TRIAGE.items[0]] })
    } catch (error) {
      code = error instanceof MercuryToolRefusal ? error.code : 'other'
    }
    expect(code).toBe('no_change')
  })

  it('refuses a plan that names a later item, repeats a key, or reaches past the Avatar', async () => {
    const { dbPath, world } = await setup()
    const h = services(dbPath, automationPort(world), botPort(world))
    const codeOf = async (args: unknown, caller = AVATAR) => {
      try {
        await h.plans.propose(caller, args)
        return 'proposed'
      } catch (error) {
        return error instanceof MercuryToolRefusal ? error.code : 'other'
      }
    }
    expect(await codeOf({ title: 'x', items: [TRIAGE.items[2], TRIAGE.items[0]] })).toBe(
      'invalid_args'
    )
    expect(await codeOf({ title: 'x', items: [TRIAGE.items[0], TRIAGE.items[0]] })).toBe(
      'invalid_args'
    )
    // enabling a schedule is the owner's: a plan can only propose it waiting for confirmation
    expect(
      await codeOf({
        title: 'x',
        items: [
          {
            key: 'schedule',
            operation: 'bot_schedule',
            args: { botId: 'b1', enabled: true, schedule: null }
          }
        ]
      })
    ).toBe('sensitive_field')
    expect(
      await codeOf(
        { title: 'x', items: [TRIAGE.items[0]] },
        {
          ...AVATAR,
          role: 'bot',
          slot: { quirkyProfileId: 'qp', role: 'bot', botId: 'b1' },
          profileKey: 'bot-profile'
        }
      )
    ).toBe('unknown_tool')
    expect(
      await codeOf({ title: 'x', items: [TRIAGE.items[0]] }, { ...AVATAR, scope: 'read' })
    ).toBe('scope_refused')
    expect(h.store.pending()).toEqual([])
  })
})

/** An assignment port over the fixture world: each assignment is one planned item. */
function fixtureAssignments(
  world: { items: BotItem[] },
  tick: () => number
): MercuryAssignmentPort {
  const records = new Map<string, MercuryAssignmentRecord>()
  const terms = new Map<string, string>()
  const stateOf = (itemId: string): MercuryAssignmentRecord['state'] => {
    const status = world.items.find((item) => item.id === itemId)?.status
    return status === 'canceled' ? 'canceled' : status === 'done' ? 'done' : 'open'
  }
  return {
    open: (input) => {
      const known = records.get(input.assignmentId)
      if (known !== undefined) {
        if (terms.get(input.assignmentId) !== JSON.stringify(input)) {
          throw new MercuryAssignmentConflict(input.assignmentId)
        }
        return { ...known, state: stateOf(known.itemId) }
      }
      const at = tick()
      const item: BotItem = {
        id: `bitm_${world.items.length + 1}`,
        botId: input.botId,
        number: world.items.length + 1,
        title: input.title,
        askedBy: 'avatar',
        asker: `assignment:${input.assignmentId}`,
        status: 'planned',
        chatId: null,
        waitingOn: null,
        question: null,
        turns: 0,
        rewakes: 0,
        cappedAt: null,
        closeNote: null,
        createdAt: at,
        updatedAt: at,
        closedAt: null
      }
      world.items.push(item)
      const record: MercuryAssignmentRecord = {
        ...input,
        itemId: item.id,
        state: 'open',
        createdAt: at
      }
      records.set(input.assignmentId, record)
      terms.set(input.assignmentId, JSON.stringify(input))
      return record
    },
    get: (assignmentId) => {
      const record = records.get(assignmentId)
      return record === undefined ? null : { ...record, state: stateOf(record.itemId) }
    },
    cancel: async (assignmentId) => {
      const record = records.get(assignmentId)
      const item = world.items.find((entry) => entry.id === record?.itemId)
      if (item === undefined || item.status === 'canceled' || item.status === 'done') {
        return false
      }
      item.status = 'canceled'
      item.closedAt = tick()
      return true
    }
  }
}
