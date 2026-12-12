import {
  BOT_TEMPLATE_PRIOR_INSTRUCTIONS,
  BOT_TEMPLATE_VERSIONS,
  botTemplate
} from '../../shared/bots/bot-templates'
import type { BotDefinition } from '../../shared/bots/bot-types'
import type { BotSoul } from './bot-soul'

const MIGRATED_KEY = 'template-migrated:'

export type BotTemplateMigrationDeps = {
  listBots(): BotDefinition[]
  getSetting(key: string): unknown
  setSetting(key: string, value: unknown): void
  /** Runs the bot's home sync, which seeds the SOUL.md marker for a bot that predates it. */
  ensureHome(bot: BotDefinition): Promise<unknown>
  update(
    botId: string,
    patch: Pick<BotDefinition, 'instructions'>,
    record: Record<string, unknown>
  ): Promise<BotDefinition | null>
  soul: Pick<BotSoul, 'offer'>
  warn(message: string, fields?: Record<string, unknown>): void
}

function versionTag(key: string, version: number): string {
  return `${key}@${version}`
}

/**
 * Brings bots made from an older template up to date, once per template version. Only templates
 * with an earlier version are touched. Text that still
 * equals an earlier template word for word is replaced and logged; text you edited gets the new
 * template as a pending SOUL.md change for you to apply or discard. An edit already waiting is
 * never overwritten: the offer retries at the next launch.
 */
export async function migrateTemplateBots(deps: BotTemplateMigrationDeps): Promise<void> {
  for (const bot of deps.listBots()) {
    const template = botTemplate(bot.template)
    // a template that never changed has nothing to update; offering it would undo your edits
    if (
      template === null ||
      bot.deletedAt !== null ||
      BOT_TEMPLATE_PRIOR_INSTRUCTIONS[template.key].length === 0
    ) {
      continue
    }
    const tag = versionTag(template.key, BOT_TEMPLATE_VERSIONS[template.key])
    if (deps.getSetting(`${MIGRATED_KEY}${bot.id}`) === tag) {
      continue
    }
    try {
      if (await migrateOne(deps, bot, template.key, template.instructions)) {
        deps.setSetting(`${MIGRATED_KEY}${bot.id}`, tag)
      }
    } catch (error) {
      deps.warn('a template update could not be applied; it retries at the next launch', {
        botId: bot.id,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
}

async function migrateOne(
  deps: BotTemplateMigrationDeps,
  bot: BotDefinition,
  key: keyof typeof BOT_TEMPLATE_PRIOR_INSTRUCTIONS,
  instructions: string
): Promise<boolean> {
  const current = bot.instructions.trim()
  if (current === instructions.trim()) {
    return true
  }
  if (BOT_TEMPLATE_PRIOR_INSTRUCTIONS[key].some((prior) => prior.trim() === current)) {
    await deps.update(bot.id, { instructions }, { by: 'template-update', template: key })
    return true
  }
  // seed the marker first, or the next wake reads the offer as Quirky's stale file and rewrites it
  await deps.ensureHome(bot)
  return deps.soul.offer(bot, instructions)
}
