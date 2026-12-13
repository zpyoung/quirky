// A bot's name, instructions and channels as Mercury supervisors read and propose them. Edits go
// through the bot runtime's own update, the path Bot settings uses, and never touch the model or
// the review repository: those stay in Bot settings, where you pick them yourself.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { BotChannel, BotDefinition } from '../../shared/bots/bot-types'
import { BotsUpdateParams } from '../../shared/rpc-contract/bots-params'
import {
  MercuryToolRefusal,
  type MercuryApplyResult,
  type MercuryProposalActor,
  type MercuryProposalOperation,
  type MercuryProposalPlan,
  type MercuryProposalTarget,
  type MercuryResourceRead,
  type MercuryToolCaller
} from './mercury-tool-contract'
import { mercuryTextDiff } from './mercury-text-diff'

export type MercuryBotPort = {
  get(botId: string): BotDefinition | null
  /** The bot runtime's update; its read and write happen before its first await. */
  update(
    botId: string,
    patch: Omit<BotChanges, 'instructions'>,
    record: Record<string, unknown>
  ): Promise<BotDefinition | null>
  /** BotSoul's pending-edit path, which never overwrites a SOUL.md edit already waiting. */
  applyInstructions(
    botId: string,
    instructions: string,
    stillCurrent: (bot: BotDefinition) => boolean
  ): Promise<{ state: 'applied'; bot: BotDefinition } | { state: 'edit-waiting' } | { state: 'moved' }>
  /** Whether a SOUL.md edit waits for the owner's Apply or Discard. */
  soulPending(botId: string): Promise<boolean>
}

type BotChanges = Partial<Pick<BotDefinition, 'name' | 'instructions' | 'channels'>>

const BOT_CHANGE_FIELDS = ['name', 'instructions', 'channels'] as const

const changesSchema = BotsUpdateParams.pick({ name: true, instructions: true, channels: true })

const updateArgs = BotsUpdateParams.pick({
  botId: true,
  name: true,
  instructions: true,
  channels: true
}).extend({
  baseRevision: z.string().min(1).describe('The revision quirky_bot_get returned.')
})

const getArgs = z
  .object({ botId: z.string().min(1).optional().describe('Omit it to read your own bot.') })
  .strict()

/** The revision of one bot record: any write to it, by anyone, moves it. */
export function mercuryBotRevision(bot: BotDefinition): string {
  return `rev:${createHash('sha256').update(JSON.stringify(bot)).digest('hex')}`
}

export function mercuryBotRead(port: MercuryBotPort): MercuryResourceRead {
  return {
    name: 'bot_get',
    description:
      "Read a bot's name, instructions and channels, with the revision a change must name.",
    roles: ['avatar', 'bot'],
    args: getArgs,
    read: (caller, args) => {
      const botId = targetBotId(caller, typeof args.botId === 'string' ? args.botId : undefined)
      const bot = liveBot(port, botId)
      return {
        bot: {
          id: bot.id,
          name: bot.name,
          instructions: bot.instructions,
          channels: bot.channels,
          paused: bot.paused
        },
        revision: mercuryBotRevision(bot)
      }
    }
  }
}

export function mercuryBotUpdate(port: MercuryBotPort): MercuryProposalOperation {
  return {
    name: 'bot_update',
    description:
      "Propose a change to a bot's name, instructions or channels. Nothing changes until your owner approves the exact change; read the outcome with quirky_proposal_get.",
    roles: ['avatar', 'bot'],
    args: updateArgs,
    sensitiveFields: ['model', 'reviewSource'],
    plan: async (caller, args) => {
      const botId = targetBotId(caller, typeof args.botId === 'string' ? args.botId : undefined)
      const bot = liveBot(port, botId)
      const revision = mercuryBotRevision(bot)
      if (args.baseRevision !== revision) {
        throw new MercuryToolRefusal(
          'stale_revision',
          'The bot changed since that revision; read it again.',
          { revision }
        )
      }
      return checkedPlan(port, caller.role, bot, readChanges(args))
    },
    replan: async (caller, target, payload) => {
      const bot = liveBot(port, targetBotId(caller, target.id))
      return checkedPlan(port, caller.role, bot, readChanges(payload))
    },
    apply: (actor, target, baseRevision, payload) =>
      applyChange(port, actor, target, baseRevision, payload)
  }
}

async function applyChange(
  port: MercuryBotPort,
  actor: MercuryProposalActor,
  target: MercuryProposalTarget,
  baseRevision: string,
  payload: Record<string, unknown>
): Promise<MercuryApplyResult> {
  const parsed = changesSchema.safeParse(payload)
  if (target.kind !== 'bot' || !parsed.success) {
    return { state: 'refused', reason: 'The proposed change no longer validates.' }
  }
  if (actor.role === 'bot' && actor.botId !== target.id) {
    return { state: 'refused', reason: 'A bot may change only itself.' }
  }
  const bot = port.get(target.id)
  if (bot === null || bot.deletedAt !== null) {
    return { state: 'refused', reason: 'That bot no longer exists.' }
  }
  const revision = mercuryBotRevision(bot)
  const changes = readChanges(parsed.data)
  if (revision !== baseRevision) {
    return { state: 'stale', revision, freshDiff: planChange(bot, changes).diff }
  }
  if (actor.role === 'bot' && addsChannels(bot, changes)) {
    return { state: 'refused', reason: 'A bot may not add channels to itself.' }
  }
  const rollback: Record<string, unknown> = {}
  for (const field of BOT_CHANGE_FIELDS) {
    if (changes[field] !== undefined) {
      rollback[field] = bot[field]
    }
  }
  const { instructions, ...others } = changes
  if (instructions !== undefined) {
    const soul = await port.applyInstructions(
      target.id,
      instructions,
      (latest) => mercuryBotRevision(latest) === baseRevision
    )
    if (soul.state !== 'applied') {
      const latest = port.get(target.id) ?? bot
      return {
        state: 'stale',
        revision: mercuryBotRevision(latest),
        freshDiff:
          soul.state === 'edit-waiting'
            ? ['SOUL.md has an edit waiting for you in Bot settings; apply or discard it first.']
            : planChange(latest, changes).diff
      }
    }
  }
  const next =
    Object.keys(others).length === 0
      ? port.get(target.id)
      : await port.update(target.id, others, { by: 'owner', via: 'mercury-proposal' })
  if (next === null) {
    return { state: 'refused', reason: 'That bot no longer exists.' }
  }
  return { state: 'applied', revision: mercuryBotRevision(next), rollback }
}

/** The plan, refused when a bot would widen what it takes work from or a SOUL.md edit waits. */
async function checkedPlan(
  port: MercuryBotPort,
  role: MercuryToolCaller['role'],
  bot: BotDefinition,
  changes: BotChanges
): Promise<MercuryProposalPlan> {
  if (role === 'bot' && addsChannels(bot, changes)) {
    throw new MercuryToolRefusal(
      'not_permitted',
      'A bot may not add channels to itself; your owner adds them in Bot settings.'
    )
  }
  if (changes.instructions !== undefined && (await port.soulPending(bot.id))) {
    throw new MercuryToolRefusal(
      'stale_revision',
      'SOUL.md has an edit waiting for your owner; it must be applied or discarded first.'
    )
  }
  return planChange(bot, changes)
}

function addsChannels(bot: BotDefinition, changes: BotChanges): boolean {
  return (changes.channels ?? []).some((channel) => !bot.channels.includes(channel))
}

function targetBotId(caller: MercuryToolCaller, named: string | undefined): string {
  if (caller.slot.role === 'bot') {
    if (named !== undefined && named !== caller.slot.botId) {
      throw new MercuryToolRefusal('not_permitted', 'A bot may read and change only itself.')
    }
    return caller.slot.botId
  }
  if (named === undefined) {
    throw new MercuryToolRefusal('invalid_args', 'Name the bot with botId.')
  }
  return named
}

function liveBot(port: MercuryBotPort, botId: string): BotDefinition {
  const bot = port.get(botId)
  if (bot === null || bot.deletedAt !== null) {
    throw new MercuryToolRefusal('not_found', `No bot ${botId} exists.`)
  }
  return bot
}

function readChanges(source: Record<string, unknown>): BotChanges {
  const parsed = changesSchema.safeParse({
    ...(source.name === undefined ? {} : { name: source.name }),
    ...(source.instructions === undefined ? {} : { instructions: source.instructions }),
    ...(source.channels === undefined ? {} : { channels: source.channels })
  })
  if (!parsed.success) {
    throw new MercuryToolRefusal('invalid_args', parsed.error.issues[0]?.message ?? 'Bad change.')
  }
  return parsed.data
}

/** The plan for `changes` on `bot` as it is: only fields that differ, each with its exact diff. */
function planChange(bot: BotDefinition, changes: BotChanges): MercuryProposalPlan {
  const payload: Record<string, unknown> = {}
  const diff: string[] = []
  const permissionChanges: string[] = []
  if (changes.name !== undefined && changes.name !== bot.name) {
    payload.name = changes.name
    diff.push(`Name: ${JSON.stringify(bot.name)} -> ${JSON.stringify(changes.name)}`)
  }
  if (changes.instructions !== undefined && changes.instructions !== bot.instructions) {
    payload.instructions = changes.instructions
    diff.push('Instructions:', ...mercuryTextDiff(bot.instructions, changes.instructions))
  }
  if (changes.channels !== undefined && !sameChannels(changes.channels, bot.channels)) {
    payload.channels = [...changes.channels]
    const added = changes.channels.filter((channel) => !bot.channels.includes(channel))
    const removed = bot.channels.filter((channel) => !changes.channels?.includes(channel))
    diff.push(`Channels: ${channelList(bot.channels)} -> ${channelList(changes.channels)}`)
    permissionChanges.push(
      ...added.map((channel) => `${bot.name} starts taking work from ${channel}`),
      ...removed.map((channel) => `${bot.name} stops taking work from ${channel}`)
    )
  }
  return {
    target: { kind: 'bot', id: bot.id },
    baseRevision: mercuryBotRevision(bot),
    payload,
    summary: `change the bot ${bot.name}: ${Object.keys(payload).join(', ') || 'nothing'}`,
    affected: [`bot ${bot.name} (${bot.id})`],
    permissionChanges,
    diff
  }
}

function sameChannels(a: readonly BotChannel[], b: readonly BotChannel[]): boolean {
  return a.length === b.length && a.every((channel) => b.includes(channel))
}

function channelList(channels: readonly BotChannel[]): string {
  return channels.length === 0 ? '(none)' : channels.join(', ')
}
