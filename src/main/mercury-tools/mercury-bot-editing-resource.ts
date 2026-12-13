// Creating bots, proposing their schedules and assigning them work, as the Avatar proposes it.
// A bot is created through the runtime's own create; a schedule always lands waiting for your
// confirmation in Bot settings; an assignment opens a planned item that nothing starts by itself.

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { isRunnableAutomationSchedule } from '../../shared/automation-schedule-parsing'
import { isKnownTimeZone } from '../../shared/automation-timezone'
import { BOT_INSTRUCTIONS_MAX, BOT_NAME_MAX } from '../../shared/bots/bot-limits'
import {
  BOT_CHANNEL_VALUES,
  type BotChannel,
  type BotDefinition,
  type BotSchedule
} from '../../shared/bots/bot-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { MercuryAssignmentConflict, type MercuryAssignmentPort } from './mercury-assignment-port'
import {
  MercuryBotWriteRefused,
  mercuryBotRevision,
  type MercuryBotGuard,
  type MercuryBotPort
} from './mercury-bot-resource'
import {
  MercuryToolRefusal,
  plannedId,
  type MercuryApplyResult,
  type MercuryPlanContext,
  type MercuryProposalOperation,
  type MercuryProposalPlan,
  type MercuryRecovery
} from './mercury-tool-contract'
import { mercuryTextDiff } from './mercury-text-diff'

type ScheduleText = Pick<BotSchedule, 'rrule' | 'timezone' | 'summary'>

export type MercuryBotEditingPort = Pick<MercuryBotPort, 'get'> & {
  list(): BotDefinition[]
  create(input: {
    id: string
    name: string
    instructions: string
    channels: BotChannel[]
  }): Promise<BotDefinition>
  remove(botId: string): Promise<BotDefinition | null>
  /** The runtime's proposeSchedule; `guard` runs between its read and its save. */
  proposeSchedule(
    botId: string,
    schedule: ScheduleText | null,
    guard: MercuryBotGuard
  ): BotDefinition | null
  assignments: MercuryAssignmentPort
}

const ABSENT = 'absent'
const BotRef = z.string().min(1).describe('A bot id, or @key for one an earlier plan item creates.')

const createArgs = z
  .object({
    name: z.string().trim().min(1).max(BOT_NAME_MAX),
    instructions: z.string().trim().min(1).max(BOT_INSTRUCTIONS_MAX),
    channels: z.array(z.enum(BOT_CHANNEL_VALUES)).max(BOT_CHANNEL_VALUES.length).optional()
  })
  .strict()
const createPayload = z.union([
  z
    .object({
      botId: z.string(),
      name: z.string(),
      instructions: z.string(),
      channels: z.array(z.enum(BOT_CHANNEL_VALUES))
    })
    .strict(),
  z.object({ delete: z.literal(true) }).strict()
])

const scheduleText = z
  .object({
    rrule: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine(isRunnableAutomationSchedule, 'Use FREQ=HOURLY, DAILY or WEEKLY.'),
    timezone: z.string().min(1).refine(isKnownTimeZone, 'Unknown time zone.'),
    summary: z.string().trim().min(1).max(300)
  })
  .strict()
const scheduleArgs = z
  .object({
    botId: BotRef,
    baseRevision: z.string().min(1).optional(),
    schedule: scheduleText
      .extend({ timezone: scheduleText.shape.timezone.optional() })
      .nullable()
      .describe('The recurring run to propose, or null to remove it.')
  })
  .strict()
/** `previous` is the schedule at the base revision, so a resumed apply can still name its rollback. */
const schedulePayload = z
  .object({ schedule: scheduleText.nullable(), previous: scheduleText.nullable() })
  .strict()

const assignArgs = z
  .object({
    botId: BotRef,
    title: z.string().trim().min(1).max(200),
    workstreamId: z.string().min(1).optional(),
    acceptance: z.array(z.string().trim().min(1).max(300)).max(10).optional()
  })
  .strict()
const assignPayload = z.union([
  z
    .object({
      assignmentId: z.string(),
      botId: z.string(),
      title: z.string(),
      workstreamId: z.string().nullable(),
      acceptance: z.array(z.string())
    })
    .strict(),
  z.object({ cancel: z.literal(true) }).strict()
])

export function mercuryBotEditingOperations(
  port: MercuryBotEditingPort
): MercuryProposalOperation[] {
  return [botCreate(port), botSchedule(port), botAssign(port)]
}

function botCreate(port: MercuryBotEditingPort): MercuryProposalOperation {
  const plan = (payload: z.infer<typeof createPayload>, bot: BotDefinition | null) => {
    if ('delete' in payload) {
      if (bot === null) {
        return emptyPlan('bot', 'nothing')
      }
      return botPlan(bot.id, mercuryBotRevision(bot), payload, `delete the bot ${bot.name}`, {
        diff: [`Delete the bot ${bot.name}; its chats stay readable and it runs nothing.`],
        permissionChanges: [`${bot.name} stops taking work`]
      })
    }
    return botPlan(payload.botId, ABSENT, payload, `create the bot ${payload.name}`, {
      diff: [
        `Create the bot ${payload.name} (${payload.botId}).`,
        `Channels: ${channelList(payload.channels)}`,
        'Instructions:',
        ...mercuryTextDiff('', payload.instructions)
      ],
      permissionChanges: payload.channels.map(
        (channel) => `${payload.name} takes work from ${channel}`
      ),
      projected: { id: payload.botId, name: payload.name, schedule: null }
    })
  }
  return {
    name: 'bot_create',
    description:
      'Propose a new bot with a name, instructions and channels. Inside a plan, a live bot with the same name is kept instead. A schedule is proposed separately and waits for your owner.',
    roles: ['avatar'],
    args: createArgs,
    sensitiveFields: ['model', 'reviewSource', 'template', 'schedule'],
    existing: (_caller, args) => {
      const name = String(args.name).toLowerCase()
      const bot = port
        .list()
        .find((entry) => entry.deletedAt === null && entry.name.toLowerCase() === name)
      return bot === undefined
        ? null
        : {
            target: { kind: 'bot', id: bot.id },
            revision: mercuryBotRevision(bot),
            record: { ...bot }
          }
    },
    plan: (_caller, args) =>
      plan(
        {
          botId: createTimeOrderedId('bot_', Date.now()),
          name: String(args.name),
          instructions: String(args.instructions),
          channels: z.array(z.enum(BOT_CHANNEL_VALUES)).parse(args.channels ?? ['home'])
        },
        null
      ),
    replan: (_caller, target, payload) =>
      plan(parse(createPayload, payload), live(port, target.id)),
    apply: async (actor, target, baseRevision, payload): Promise<MercuryApplyResult> => {
      const parsed = createPayload.safeParse(payload)
      if (!parsed.success || actor.role !== 'avatar') {
        return { state: 'refused', reason: 'Only the Avatar proposes new bots.' }
      }
      const bot = live(port, target.id)
      if ('delete' in parsed.data) {
        if (bot === null || mercuryBotRevision(bot) !== baseRevision) {
          return stale(bot, [])
        }
        const deleted = await port.remove(bot.id)
        return deleted === null
          ? { state: 'refused', reason: 'That bot no longer exists.' }
          : { state: 'applied', revision: mercuryBotRevision(deleted), rollback: {} }
      }
      if (port.get(target.id) !== null || baseRevision !== ABSENT) {
        return stale(bot, [`A bot ${target.id} already exists.`])
      }
      const created = await port.create({ ...parsed.data, id: parsed.data.botId })
      return { state: 'applied', revision: mercuryBotRevision(created), rollback: { delete: true } }
    },
    recover: async (target, _base, payload): Promise<MercuryRecovery> => {
      const parsed = createPayload.safeParse(payload)
      const bot = port.get(target.id)
      if (!parsed.success || 'delete' in parsed.data) {
        return { state: 'unknown', reason: 'Read the bot and retry by hand.' }
      }
      if (bot === null) {
        return { state: 'not_applied' }
      }
      return {
        state: 'applied',
        result: { state: 'applied', revision: mercuryBotRevision(bot), rollback: { delete: true } }
      }
    }
  }
}

function botSchedule(port: MercuryBotEditingPort): MercuryProposalOperation {
  const plan = (
    botId: string,
    bot: Pick<BotDefinition, 'name' | 'schedule'>,
    baseRevision: string,
    schedule: ScheduleText | null
  ) => {
    const before = bot.schedule
    if (sameSchedule(before, schedule) && !confirmed(before)) {
      return emptyPlan('bot', botId)
    }
    const previous = before === null ? null : scheduleOnly(before)
    return botPlan(
      botId,
      baseRevision,
      { schedule, previous },
      `propose a schedule for ${bot.name}`,
      {
        diff: [`Schedule: ${scheduleLine(before)} -> ${scheduleLine(schedule)}`],
        permissionChanges:
          schedule === null
            ? []
            : [
                `${bot.name} would run ${schedule.summary} once you confirm it in Bot settings`,
                ...(confirmed(before)
                  ? ['The confirmed schedule stops until you confirm this one']
                  : [])
              ]
      }
    )
  }
  return {
    name: 'bot_schedule',
    description:
      "Propose a bot's recurring run, or null to remove it. It never runs until your owner confirms it in Bot settings.",
    roles: ['avatar'],
    args: scheduleArgs,
    sensitiveFields: ['confirmedAt', 'enabled', 'nextRunAt'],
    plan: (_caller, args, context) => {
      const target = scheduleTarget(port, String(args.botId), args.baseRevision, context)
      const requested =
        args.schedule === null
          ? null
          : parse(scheduleText, {
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              ...z.record(z.string(), z.unknown()).parse(args.schedule)
            })
      return plan(target.id, target.bot, target.revision, requested)
    },
    replan: (_caller, target, payload) => {
      const bot = live(port, target.id)
      if (bot === null) {
        throw new MercuryToolRefusal('not_found', `No bot ${target.id} exists.`)
      }
      return plan(bot.id, bot, mercuryBotRevision(bot), parse(schedulePayload, payload).schedule)
    },
    apply: async (actor, target, baseRevision, payload) => {
      const parsed = schedulePayload.safeParse(payload)
      const bot = live(port, target.id)
      if (!parsed.success || actor.role !== 'avatar') {
        return { state: 'refused', reason: 'The proposed schedule no longer validates.' }
      }
      if (bot === null) {
        return stale(bot, [])
      }
      let next: BotDefinition | null
      try {
        next = port.proposeSchedule(bot.id, parsed.data.schedule, (stored) => {
          if (mercuryBotRevision(stored) !== baseRevision) {
            throw new MercuryBotWriteRefused('stale', mercuryBotRevision(stored))
          }
        })
      } catch (error) {
        if (error instanceof MercuryBotWriteRefused) {
          return { state: 'stale', revision: error.revision, freshDiff: [] }
        }
        throw error
      }
      if (next === null) {
        return { state: 'refused', reason: 'That bot no longer exists.' }
      }
      return {
        state: 'applied',
        revision: mercuryBotRevision(next),
        rollback: { schedule: parsed.data.previous, previous: parsed.data.schedule }
      }
    },
    recover: async (target, baseRevision, payload) => {
      const parsed = schedulePayload.safeParse(payload)
      const bot = live(port, target.id)
      if (!parsed.success || bot === null) {
        return { state: 'unknown', reason: 'Read the bot and retry by hand.' }
      }
      if (mercuryBotRevision(bot) === baseRevision) {
        return { state: 'not_applied' }
      }
      const landed = sameSchedule(bot.schedule, parsed.data.schedule) && !confirmed(bot.schedule)
      return landed
        ? {
            state: 'applied',
            result: {
              state: 'applied',
              revision: mercuryBotRevision(bot),
              rollback: { schedule: parsed.data.previous, previous: parsed.data.schedule }
            }
          }
        : { state: 'unknown', reason: 'The bot moved on; read it and retry.' }
    }
  }
}

function botAssign(port: MercuryBotEditingPort): MercuryProposalOperation {
  const planAssign = (payload: z.infer<typeof assignPayload>, assignmentId: string) => {
    if ('cancel' in payload) {
      const record = port.assignments.get(assignmentId)
      if (record === null || record.state !== 'open') {
        return emptyPlan('assignment', assignmentId)
      }
      return assignmentPlan(
        assignmentId,
        record.itemId,
        payload,
        `cancel the assignment ${record.title}`,
        [`Cancel the planned item "${record.title}".`]
      )
    }
    return assignmentPlan(assignmentId, ABSENT, payload, `assign ${payload.title}`, [
      `Open a planned item "${payload.title}" for ${payload.botId}; nothing starts it by itself.`,
      ...(payload.workstreamId === null ? [] : [`Workstream: ${payload.workstreamId}`]),
      ...payload.acceptance.map((line) => `Accept when: ${line}`)
    ])
  }
  return {
    name: 'bot_assign',
    description:
      'Propose assigning work to a bot: a planned item with a title and acceptance criteria. Nothing starts it by itself.',
    roles: ['avatar'],
    args: assignArgs,
    plan: (_caller, args, context) => {
      const { id: botId, planned } = plannedId(String(args.botId), 'bot', context)
      if (planned === null && live(port, botId) === null) {
        throw new MercuryToolRefusal('not_found', `No bot ${botId} exists.`)
      }
      const assignmentId = `asg_${randomUUID()}`
      return planAssign(
        {
          assignmentId,
          botId,
          title: String(args.title),
          workstreamId: typeof args.workstreamId === 'string' ? args.workstreamId : null,
          acceptance: z.array(z.string()).parse(args.acceptance ?? [])
        },
        assignmentId
      )
    },
    replan: (_caller, target, payload) => planAssign(parse(assignPayload, payload), target.id),
    apply: async (actor, target, baseRevision, payload) => {
      const parsed = assignPayload.safeParse(payload)
      if (!parsed.success || actor.role !== 'avatar') {
        return { state: 'refused', reason: 'The proposed assignment no longer validates.' }
      }
      if ('cancel' in parsed.data) {
        const canceled = await port.assignments.cancel(target.id)
        return canceled
          ? { state: 'applied', revision: `canceled:${target.id}`, rollback: {} }
          : { state: 'stale', revision: `closed:${target.id}`, freshDiff: [] }
      }
      if (live(port, parsed.data.botId) === null) {
        return { state: 'refused', reason: 'That bot no longer exists.' }
      }
      if (baseRevision !== ABSENT || port.assignments.get(target.id) !== null) {
        return { state: 'stale', revision: `open:${target.id}`, freshDiff: [] }
      }
      try {
        const record = port.assignments.open({ ...parsed.data, parentAssignmentId: null })
        return { state: 'applied', revision: record.itemId, rollback: { cancel: true } }
      } catch (error) {
        if (error instanceof MercuryAssignmentConflict) {
          return { state: 'refused', reason: error.message }
        }
        throw error
      }
    },
    recover: async (target) => {
      const record = port.assignments.get(target.id)
      return record === null
        ? { state: 'not_applied' }
        : {
            state: 'applied',
            result: { state: 'applied', revision: record.itemId, rollback: { cancel: true } }
          }
    }
  }
}

/** The bot a schedule targets: a live one at the revision named, or one an earlier item creates. */
function scheduleTarget(
  port: MercuryBotEditingPort,
  ref: string,
  baseRevision: unknown,
  context: MercuryPlanContext | undefined
): { id: string; bot: Pick<BotDefinition, 'name' | 'schedule'>; revision: string } {
  const { id, planned } = plannedId(ref, 'bot', context)
  if (planned !== null) {
    const record = planned.record
    return {
      id,
      bot: { name: typeof record.name === 'string' ? record.name : id, schedule: null },
      revision: planned.revision
    }
  }
  const bot = live(port, id)
  if (bot === null) {
    throw new MercuryToolRefusal('not_found', `No bot ${id} exists.`)
  }
  const revision = mercuryBotRevision(bot)
  if (baseRevision !== revision) {
    throw new MercuryToolRefusal('stale_revision', 'The bot changed since that revision.', {
      revision
    })
  }
  return { id, bot, revision }
}

function botPlan(
  botId: string,
  baseRevision: string,
  payload: Record<string, unknown>,
  summary: string,
  lines: Pick<MercuryProposalPlan, 'diff' | 'permissionChanges'> & {
    projected?: Record<string, unknown>
  }
): MercuryProposalPlan {
  return {
    target: { kind: 'bot', id: botId },
    baseRevision,
    payload,
    summary,
    affected: [`bot ${botId}`],
    ...lines
  }
}

function assignmentPlan(
  assignmentId: string,
  baseRevision: string,
  payload: Record<string, unknown>,
  summary: string,
  diff: string[]
): MercuryProposalPlan {
  return {
    target: { kind: 'assignment', id: assignmentId },
    baseRevision,
    payload,
    summary,
    affected: [`assignment ${assignmentId}`],
    permissionChanges: [],
    diff
  }
}

function emptyPlan(kind: string, id: string): MercuryProposalPlan {
  return {
    target: { kind, id },
    baseRevision: ABSENT,
    payload: {},
    summary: 'change nothing',
    affected: [],
    permissionChanges: [],
    diff: []
  }
}

function live(port: MercuryBotEditingPort, botId: string): BotDefinition | null {
  const bot = port.get(botId)
  return bot === null || bot.deletedAt !== null ? null : bot
}

function stale(bot: BotDefinition | null, freshDiff: string[]): MercuryApplyResult {
  return { state: 'stale', revision: bot === null ? ABSENT : mercuryBotRevision(bot), freshDiff }
}

function parse<T>(schema: z.ZodType<T>, payload: Record<string, unknown>): T {
  const parsed = schema.safeParse(payload)
  if (!parsed.success) {
    throw new MercuryToolRefusal('invalid_args', 'That change no longer validates.')
  }
  return parsed.data
}

function confirmed(schedule: BotSchedule | null): boolean {
  return schedule !== null && schedule.confirmedAt !== null
}

function scheduleOnly(schedule: BotSchedule): ScheduleText {
  return { rrule: schedule.rrule, timezone: schedule.timezone, summary: schedule.summary }
}

function sameSchedule(a: ScheduleText | null, b: ScheduleText | null): boolean {
  return a === null || b === null
    ? a === b
    : a.rrule === b.rrule && a.timezone === b.timezone && a.summary === b.summary
}

function scheduleLine(schedule: ScheduleText | null): string {
  return schedule === null
    ? '(none)'
    : `${schedule.summary} [${schedule.rrule}, ${schedule.timezone}]`
}

function channelList(channels: readonly BotChannel[]): string {
  return channels.length === 0 ? '(none)' : channels.join(', ')
}
