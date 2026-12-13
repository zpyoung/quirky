import { BOT_INSTRUCTIONS_MAX } from '../../shared/bots/bot-limits'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { BotSoulPending } from '../../shared/rpc-contract/bots-params'
import {
  parseSoul,
  readSoul,
  soulHash,
  soulIsPending,
  soulText,
  withSoulLock,
  writeSoul,
  type BotSoulMarker
} from './bot-home'

export type BotSoulErrorCode = 'not_found' | 'soul_changed' | 'soul_invalid' | 'no_pending'

export class BotSoulError extends Error {
  constructor(
    readonly code: BotSoulErrorCode,
    message: string
  ) {
    super(message)
  }
}

export type BotSoulDeps = {
  getBot(botId: string): BotDefinition | null
  /** The runtime's confirmed update, which saves the bot and then brings its home in line. */
  update(
    botId: string,
    patch: Pick<BotDefinition, 'instructions'>,
    record: Record<string, unknown>
  ): Promise<BotDefinition | null>
  homePath(botId: string): string
  marker: BotSoulMarker
  log(botId: string, body: Record<string, unknown>): void
}

function invalidReason(instructions: string): BotSoulPending['error'] {
  if (instructions.length === 0) {
    return 'empty'
  }
  return instructions.length > BOT_INSTRUCTIONS_MAX ? 'too-long' : null
}

/**
 * SOUL.md edits that wait for you. The bot keeps running on its confirmed instructions until you
 * apply an edit; Discard puts the file back. Both name the file hash you saw, so an edit made after
 * you looked is never settled for you.
 */
export class BotSoul {
  constructor(private readonly deps: BotSoulDeps) {}

  async pending(bot: BotDefinition): Promise<BotSoulPending | null> {
    const file = await readSoul(this.deps.homePath(bot.id))
    if (file === null || !soulIsPending(file, this.deps.marker.get(bot.id), bot)) {
      return null
    }
    const { instructions } = parseSoul(file.text)
    return {
      hash: file.hash,
      current: bot.instructions.trim(),
      proposed: instructions,
      detectedAt: file.mtimeMs,
      error: invalidReason(instructions)
    }
  }

  private requireBot(botId: string): BotDefinition {
    const bot = this.deps.getBot(botId)
    if (bot === null || bot.deletedAt !== null) {
      throw new BotSoulError('not_found', 'That bot was not found.')
    }
    return bot
  }

  /** Reads the pending edit you saw, under the home's SOUL.md lock; throws when it moved on. */
  private async seenPending(bot: BotDefinition, hash: string): Promise<string> {
    const file = await readSoul(this.deps.homePath(bot.id))
    if (file === null || file.hash !== hash) {
      throw new BotSoulError('soul_changed', 'SOUL.md changed since you looked; review it again.')
    }
    if (!soulIsPending(file, this.deps.marker.get(bot.id), bot)) {
      throw new BotSoulError('no_pending', 'SOUL.md has no change waiting.')
    }
    return file.text
  }

  /**
   * Makes the edit you saw the bot's instructions from its next run. Afterwards SOUL.md is
   * `soulText(bot)` with the marker on its hash, so nothing shows as pending.
   */
  async apply(botId: string, hash: string, via = 'soul-apply'): Promise<BotDefinition> {
    const bot = this.requireBot(botId)
    const instructions = await withSoulLock(this.deps.homePath(botId), async () => {
      const { instructions: proposed } = parseSoul(await this.seenPending(bot, hash))
      if (invalidReason(proposed) !== null) {
        throw new BotSoulError(
          'soul_invalid',
          `SOUL.md must hold instructions of at most ${BOT_INSTRUCTIONS_MAX} characters.`
        )
      }
      return proposed
    })
    // the update's ensureHome reclaims the file, which already says these instructions
    const updated = await this.deps.update(
      botId,
      { instructions },
      {
        by: 'owner',
        via,
        fromHash: hash,
        toHash: soulHash(soulText({ ...bot, instructions }))
      }
    )
    if (updated === null) {
      throw new BotSoulError('not_found', 'That bot was not found.')
    }
    return updated
  }

  /** Puts SOUL.md back to the instructions the bot runs on. */
  async discard(botId: string, hash: string): Promise<BotDefinition> {
    const bot = this.requireBot(botId)
    const folderPath = this.deps.homePath(botId)
    await withSoulLock(folderPath, async () => {
      await this.seenPending(bot, hash)
      const soul = soulText(bot)
      await writeSoul(folderPath, soul)
      this.deps.marker.set(bot.id, soulHash(soul))
    })
    this.deps.log(bot.id, { event: 'soul-discarded', by: 'owner', hash })
    return bot
  }

  /**
   * Applies instructions you approved in a reviewed proposal along the pending-edit path: offered
   * as a SOUL.md edit, then applied by its hash like Apply. Another edit already waiting is never
   * overwritten; `stillCurrent` rechecks the bot record right before the confirmed update, and a
   * bot that moved gets its SOUL.md put back.
   */
  async applyProposed(
    botId: string,
    instructions: string,
    stillCurrent: (bot: BotDefinition) => boolean
  ): Promise<
    { state: 'applied'; bot: BotDefinition } | { state: 'edit-waiting' } | { state: 'moved' }
  > {
    const bot = this.requireBot(botId)
    if (!(await this.offer(bot, instructions))) {
      return { state: 'edit-waiting' }
    }
    const file = await readSoul(this.deps.homePath(botId))
    const latest = this.deps.getBot(botId)
    if (file === null || latest === null || latest.deletedAt !== null || !stillCurrent(latest)) {
      if (file !== null) {
        await this.discard(botId, file.hash).catch(() => undefined)
      }
      return { state: 'moved' }
    }
    try {
      return { state: 'applied', bot: await this.apply(botId, file.hash, 'mercury-proposal') }
    } catch (error) {
      if (error instanceof BotSoulError && error.code !== 'soul_invalid') {
        return { state: 'edit-waiting' }
      }
      throw error
    }
  }

  /** Whether a SOUL.md edit waits for your Apply or Discard. */
  async hasPending(botId: string): Promise<boolean> {
    const bot = this.deps.getBot(botId)
    return bot !== null && (await this.pending(bot)) !== null
  }

  /**
   * Offers `instructions` as a pending SOUL.md change without touching the bot or the marker.
   * Returns false, writing nothing, while another edit already waits, so it is never overwritten.
   * The caller must have run the bot's home sync first, so the marker exists and names Quirky's text.
   */
  async offer(bot: BotDefinition, instructions: string): Promise<boolean> {
    const folderPath = this.deps.homePath(bot.id)
    return withSoulLock(folderPath, async () => {
      const file = await readSoul(folderPath)
      const marker = this.deps.marker.get(bot.id)
      if (marker === null || soulIsPending(file, marker, bot)) {
        return false
      }
      await writeSoul(folderPath, soulText({ ...bot, instructions }))
      return true
    })
  }
}
