// A bot as Mercury supervisors read and propose it. A name change or a channel removal goes through
// the bot runtime's own update with the revision checked inside that write; new instructions only
// become a pending SOUL.md edit you apply in Bot settings. Nothing here adds a channel or touches
// the model or the review repository, so a proposal never widens what a bot may reach.

import { createHash } from 'node:crypto'
import { diffLines } from 'diff'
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

/** Runs on the stored bot between the write's read and its save; a throw writes nothing. */
export type MercuryBotGuard = (bot: BotDefinition) => void

export type MercuryBotPort = {
  get(botId: string): BotDefinition | null
  update(
    botId: string,
    patch: Partial<Pick<BotDefinition, 'name' | 'channels'>>,
    record: Record<string, unknown>,
    guard: MercuryBotGuard
  ): Promise<BotDefinition | null>
  /** Offers `instructions` as the pending SOUL.md edit; false while another edit waits. */
  offerInstructions(botId: string, instructions: string, guard: MercuryBotGuard): Promise<boolean>
}

/** Thrown by a guard when the write must not happen. */
export class MercuryBotWriteRefused extends Error {
  constructor(
    readonly reason: 'stale' | 'not_permitted',
    readonly revision: string
  ) {
    super(reason)
  }
}

const SENSITIVE = ['model', 'reviewSource'] as const
const baseRevision = z.string().min(1).describe('The revision quirky_bot_get returned.')
const botId = z.string().min(1).optional().describe('Omit it to change your own bot.')
const updateFields = BotsUpdateParams.pick({ name: true, channels: true })
const updateArgs = BotsUpdateParams.pick({ name: true, channels: true }).extend({
  botId,
  baseRevision
})
const instructionsFields = BotsUpdateParams.pick({ instructions: true })
const instructionsArgs = BotsUpdateParams.pick({ instructions: true }).extend({
  botId,
  baseRevision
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
      const bot = liveBot(port, targetBotId(caller, optionalId(args.botId)))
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
      "Propose renaming a bot or removing some of its channels. A proposal can't add a channel. Nothing changes until your owner approves the exact change; read the outcome with quirky_proposal_get.",
    roles: ['avatar', 'bot'],
    args: updateArgs,
    sensitiveFields: [...SENSITIVE, 'instructions'],
    plan: (caller, args) => {
      const bot = currentAt(port, caller, args)
      return planUpdate(bot, readFields(updateFields, args))
    },
    replan: (caller, target, payload) =>
      planUpdate(liveBot(port, targetBotId(caller, target.id)), readFields(updateFields, payload)),
    apply: async (actor, target, base, payload) => {
      const changes = readFields(updateFields, payload)
      const rollback: Record<string, unknown> = {}
      return guardedWrite(actor, target, base, (guard) =>
        port.update(target.id, changes, { by: 'owner', via: 'mercury-proposal' }, (bot) => {
          guard(bot)
          if (changes.channels?.some((channel) => !bot.channels.includes(channel))) {
            throw new MercuryBotWriteRefused('not_permitted', mercuryBotRevision(bot))
          }
          for (const field of ['name', 'channels'] as const) {
            if (changes[field] !== undefined) {
              rollback[field] = bot[field]
            }
          }
        })
      ).then((result): MercuryApplyResult =>
        result.state === 'written'
          ? { state: 'applied', revision: result.revision, rollback }
          : staleOrRefused(result, () => planUpdate(liveBot(port, target.id), changes).diff)
      )
    }
  }
}

export function mercuryBotInstructions(port: MercuryBotPort): MercuryProposalOperation {
  return {
    name: 'bot_instructions',
    description:
      'Propose new instructions for a bot. Once approved they wait as a SOUL.md edit your owner applies in Bot settings; the bot keeps its current instructions until then.',
    roles: ['avatar', 'bot'],
    args: instructionsArgs,
    sensitiveFields: [...SENSITIVE, 'name', 'channels'],
    plan: (caller, args) =>
      planInstructions(currentAt(port, caller, args), readFields(instructionsFields, args)),
    replan: (caller, target, payload) =>
      planInstructions(
        liveBot(port, targetBotId(caller, target.id)),
        readFields(instructionsFields, payload)
      ),
    apply: async (actor, target, base, payload) => {
      const { instructions } = readFields(instructionsFields, payload)
      if (instructions === undefined) {
        return { state: 'refused', reason: 'The proposal names no instructions.' }
      }
      let offered = false
      const result = await guardedWrite(actor, target, base, async (guard) => {
        offered = await port.offerInstructions(target.id, instructions, guard)
        return port.get(target.id)
      })
      if (result.state !== 'written') {
        return staleOrRefused(
          result,
          () => planInstructions(liveBot(port, target.id), { instructions }).diff
        )
      }
      return offered
        ? { state: 'applied', revision: result.revision, rollback: {} }
        : { state: 'refused', reason: 'Another SOUL.md edit already waits for your owner.' }
    }
  }
}

type WriteResult =
  | { state: 'written'; revision: string }
  | { state: 'stale'; revision: string }
  | { state: 'refused'; reason: string }

/** Runs `write` with a guard that refuses a moved record or a bot changing another bot. */
async function guardedWrite(
  actor: MercuryProposalActor,
  target: MercuryProposalTarget,
  base: string,
  write: (guard: MercuryBotGuard) => Promise<BotDefinition | null>
): Promise<WriteResult> {
  if (target.kind !== 'bot' || (actor.role === 'bot' && actor.botId !== target.id)) {
    return { state: 'refused', reason: 'A bot may change only itself.' }
  }
  try {
    const next = await write((bot) => {
      const revision = mercuryBotRevision(bot)
      if (bot.deletedAt !== null) {
        throw new MercuryBotWriteRefused('not_permitted', revision)
      }
      if (revision !== base) {
        throw new MercuryBotWriteRefused('stale', revision)
      }
    })
    return next === null
      ? { state: 'refused', reason: 'That bot no longer exists.' }
      : { state: 'written', revision: mercuryBotRevision(next) }
  } catch (error) {
    if (!(error instanceof MercuryBotWriteRefused)) {
      throw error
    }
    return error.reason === 'stale'
      ? { state: 'stale', revision: error.revision }
      : { state: 'refused', reason: 'That change would give the bot more than it has.' }
  }
}

function staleOrRefused(
  result: Exclude<WriteResult, { state: 'written' }>,
  freshDiff: () => string[]
): MercuryApplyResult {
  if (result.state === 'refused') {
    return result
  }
  try {
    return { state: 'stale', revision: result.revision, freshDiff: freshDiff() }
  } catch {
    return { state: 'stale', revision: result.revision, freshDiff: [] }
  }
}

function currentAt(
  port: MercuryBotPort,
  caller: MercuryToolCaller,
  args: Record<string, unknown>
): BotDefinition {
  const bot = liveBot(port, targetBotId(caller, optionalId(args.botId)))
  const revision = mercuryBotRevision(bot)
  if (args.baseRevision !== revision) {
    throw new MercuryToolRefusal(
      'stale_revision',
      'The bot changed since that revision; read it again.',
      { revision }
    )
  }
  return bot
}

function optionalId(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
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

function readFields<T>(schema: z.ZodType<T>, source: Record<string, unknown>): T {
  const picked = Object.fromEntries(
    ['name', 'channels', 'instructions'].flatMap((key) =>
      source[key] === undefined ? [] : [[key, source[key]]]
    )
  )
  const parsed = schema.safeParse(picked)
  if (!parsed.success) {
    throw new MercuryToolRefusal('invalid_args', parsed.error.issues[0]?.message ?? 'Bad change.')
  }
  return parsed.data
}

/** A rename or channel removal on `bot` as it is: only fields that differ, each with its diff. */
function planUpdate(
  bot: BotDefinition,
  changes: { name?: string; channels?: BotChannel[] }
): MercuryProposalPlan {
  const payload: Record<string, unknown> = {}
  const diff: string[] = []
  const permissionChanges: string[] = []
  if (changes.name !== undefined && changes.name !== bot.name) {
    payload.name = changes.name
    diff.push(`Name: ${JSON.stringify(bot.name)} -> ${JSON.stringify(changes.name)}`)
  }
  const channels = changes.channels
  if (channels !== undefined && !sameChannels(channels, bot.channels)) {
    if (channels.some((channel) => !bot.channels.includes(channel))) {
      throw new MercuryToolRefusal(
        'not_permitted',
        'A proposal can only remove channels; your owner adds them in Bot settings.'
      )
    }
    payload.channels = [...channels]
    diff.push(`Channels: ${channelList(bot.channels)} -> ${channelList(channels)}`)
    permissionChanges.push(
      ...bot.channels
        .filter((channel) => !channels.includes(channel))
        .map((channel) => `${bot.name} stops taking work from ${channel}`)
    )
  }
  return plan(bot, payload, diff, permissionChanges)
}

function planInstructions(
  bot: BotDefinition,
  changes: { instructions?: string }
): MercuryProposalPlan {
  const payload: Record<string, unknown> = {}
  const diff: string[] = []
  if (changes.instructions !== undefined && changes.instructions !== bot.instructions) {
    payload.instructions = changes.instructions
    diff.push(
      'Instructions, as a SOUL.md edit you apply in Bot settings:',
      ...textDiff(bot.instructions, changes.instructions)
    )
  }
  return plan(bot, payload, diff, [])
}

function plan(
  bot: BotDefinition,
  payload: Record<string, unknown>,
  diff: string[],
  permissionChanges: string[]
): MercuryProposalPlan {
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

function textDiff(before: string, after: string): string[] {
  return diffLines(before, after).flatMap((part) => {
    const mark = part.added ? '+ ' : part.removed ? '- ' : '  '
    return part.value
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => `${mark}${line}`)
  })
}

function sameChannels(a: readonly BotChannel[], b: readonly BotChannel[]): boolean {
  return a.length === b.length && a.every((channel) => b.includes(channel))
}

function channelList(channels: readonly BotChannel[]): string {
  return channels.length === 0 ? '(none)' : channels.join(', ')
}
