// What creating bots, proposing their schedules and assigning them work go through: the bot
// runtime's own writes, and the plan shapes those proposals share.

import type { z } from 'zod'
import type { BotChannel, BotDefinition, BotSchedule } from '../../shared/bots/bot-types'
import type { MercuryAssignmentPort } from './mercury-assignment-port'
import type { MercuryBotGuard, MercuryBotPort } from './mercury-bot-resource'
import { MercuryToolRefusal, type MercuryProposalPlan } from './mercury-tool-contract'

export const ABSENT = 'absent'

export type ScheduleText = Pick<BotSchedule, 'rrule' | 'timezone' | 'summary'>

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

export function emptyPlan(kind: string, id: string): MercuryProposalPlan {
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

export function live(port: MercuryBotEditingPort, botId: string): BotDefinition | null {
  const bot = port.get(botId)
  return bot === null || bot.deletedAt !== null ? null : bot
}

export function parse<T>(schema: z.ZodType<T>, payload: Record<string, unknown>): T {
  const parsed = schema.safeParse(payload)
  if (!parsed.success) {
    throw new MercuryToolRefusal('invalid_args', 'That change no longer validates.')
  }
  return parsed.data
}
