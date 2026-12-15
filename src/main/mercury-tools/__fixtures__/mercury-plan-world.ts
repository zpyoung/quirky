// The bots, assignments and launches one Quirky run sees, kept outside any one plan service so a
// restart reads the same world, as bots.db would. Every side effect is logged in `events`.

import type { Automation } from '../../../shared/automations-types'
import type { BotDefinition } from '../../../shared/bots/bot-types'
import {
  MercuryAssignmentConflict,
  type MercuryAssignmentInput,
  type MercuryAssignmentPort,
  type MercuryAssignmentRecord
} from '../mercury-assignment-port'
import type { MercuryAutomationPort } from '../mercury-automation-resource'
import type { MercuryBotEditingPort } from '../mercury-bot-editing-port'

export const TRIAGE_PLAN = {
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

export type MercuryPlanWorld = {
  bots: Map<string, BotDefinition>
  automations: Map<string, Automation>
  assignments: Map<string, MercuryAssignmentRecord>
  events: string[]
}

export function mercuryPlanWorld(): MercuryPlanWorld {
  return { bots: new Map(), automations: new Map(), assignments: new Map(), events: [] }
}

export function mercuryPlanAutomationPort(world: MercuryPlanWorld): MercuryAutomationPort {
  let at = 2_000
  const tick = () => (at += 1)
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
        createdAt: tick(),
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
      const next: Automation = { ...current, ...updates, updatedAt: tick() }
      world.automations.set(id, next)
      return next
    },
    remove: async (id) => {
      world.automations.delete(id)
    }
  }
}

/**
 * The bot runtime's writes over `world`. With `stopAfterSave`, creating a bot saves it and never
 * returns, the way Quirky quitting mid-apply leaves it; otherwise the new bot greets its home.
 */
export function mercuryPlanBotPort(
  world: MercuryPlanWorld,
  options: { stopAfterSave?: boolean } = {}
): MercuryBotEditingPort {
  let at = 1_000
  const tick = () => (at += 1)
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
        createdAt: tick(),
        updatedAt: at,
        deletedAt: null
      }
      world.bots.set(bot.id, bot)
      world.events.push(`created ${bot.name}`)
      if (options.stopAfterSave) {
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
      const deleted = { ...bot, deletedAt: tick() }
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
        updatedAt: tick()
      }
      world.bots.set(id, next)
      world.events.push(`schedule proposed for ${bot.name}`)
      return next
    },
    assignments: worldAssignments(world, tick)
  }
}

function worldAssignments(world: MercuryPlanWorld, tick: () => number): MercuryAssignmentPort {
  return {
    open: (input) => {
      const existing = world.assignments.get(input.assignmentId)
      if (existing) {
        if (!sameTerms(existing, input)) {
          throw new MercuryAssignmentConflict(input.assignmentId)
        }
        return existing
      }
      const record: MercuryAssignmentRecord = {
        ...input,
        itemId: `bitm_${world.assignments.size + 1}`,
        state: 'open',
        createdAt: tick()
      }
      world.assignments.set(input.assignmentId, record)
      world.events.push(`assigned ${input.title}`)
      return record
    },
    get: (id) => world.assignments.get(id) ?? null,
    cancel: async (id) => {
      const record = world.assignments.get(id)
      if (!record || record.state !== 'open') {
        return false
      }
      world.assignments.set(id, { ...record, state: 'canceled' })
      return true
    }
  }
}

function sameTerms(record: MercuryAssignmentInput, input: MercuryAssignmentInput): boolean {
  return (
    record.botId === input.botId &&
    record.title === input.title &&
    record.workstreamId === input.workstreamId &&
    record.parentAssignmentId === input.parentAssignmentId &&
    record.acceptance.join('\n') === input.acceptance.join('\n')
  )
}
