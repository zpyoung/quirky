import { readFile, rm, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { BOT_TEMPLATE_PRIOR_INSTRUCTIONS, botTemplate } from '../../shared/bots/bot-templates'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { soulText } from './bot-home'
import {
  createSoulWorld,
  SOUL_MARKER_PREFIX,
  testBot,
  type SoulWorld
} from './bot-soul.test-fixture'
import { migrateTemplateBots } from './bot-template-migration'

const NEW_TEMPLATE = botTemplate('pr-shepherd')?.instructions ?? ''
const OLD_TEMPLATE = BOT_TEMPLATE_PRIOR_INSTRUCTIONS['pr-shepherd'][0] ?? ''
let world: SoulWorld

afterEach(async () => {
  await rm(world.profileDirectory, { recursive: true, force: true })
})

function shepherd(instructions: string): BotDefinition {
  return testBot({ template: 'pr-shepherd', instructions })
}

function migrate(): Promise<void> {
  return migrateTemplateBots({
    listBots: () => world.store.listBots(),
    getSetting: (key) => world.store.getSetting(key),
    setSetting: (key, value) => world.store.setSetting(key, value),
    ensureHome: (bot) => world.ensureHome(bot),
    update: (botId, patch, record) => world.runtime.update(botId, patch, record),
    soul: world.soul,
    warn: () => {}
  })
}

/** An old Shepherd as it is on disk before this change: SOUL.md written, no marker recorded. */
async function oldShepherd(instructions: string): Promise<BotDefinition> {
  const bot = shepherd(instructions)
  world = await createSoulWorld([bot])
  await world.ensureHome(bot)
  world.store.deleteSetting(`${SOUL_MARKER_PREFIX}${bot.id}`)
  return bot
}

describe('updating existing Shepherds (SC-36)', () => {
  it('replaces instructions that still equal the old template, and logs the update', async () => {
    const bot = await oldShepherd(OLD_TEMPLATE)
    await migrate()
    expect(world.store.getBot(bot.id)?.instructions).toBe(NEW_TEMPLATE)
    expect(world.logs).toContainEqual(
      expect.objectContaining({ event: 'updated', fields: ['instructions'], by: 'template-update' })
    )
  })

  it('offers the new template to an edited Shepherd, and the offer survives the next wake', async () => {
    const bot = await oldShepherd(`${OLD_TEMPLATE}\n- Also watch the docs repo.`)
    await migrate()
    expect(world.store.getBot(bot.id)?.instructions).toBe(bot.instructions)
    expect(await world.soul.pending(bot)).toMatchObject({ proposed: NEW_TEMPLATE })

    // the next wake runs the home sync; it must not read the offer as Quirky's own stale file
    await world.ensureHome(world.store.getBot(bot.id) ?? bot)
    expect(await readFile(world.soulPath(bot.id), 'utf8')).toBe(
      soulText({ ...bot, instructions: NEW_TEMPLATE })
    )
    expect(await world.soul.pending(bot)).toMatchObject({ proposed: NEW_TEMPLATE })
  })

  it('never overwrites an edit already waiting, and offers again at a later launch', async () => {
    const bot = await oldShepherd('my own Shepherd rules')
    await world.ensureHome(bot)
    await writeFile(world.soulPath(bot.id), '# Shepherd\n\nmy unapplied edit\n', 'utf8')
    await migrate()
    expect(await world.soul.pending(bot)).toMatchObject({ proposed: 'my unapplied edit' })

    const pending = await world.soul.pending(bot)
    await world.soul.discard(bot.id, pending?.hash ?? '')
    await migrate()
    expect(await world.soul.pending(bot)).toMatchObject({ proposed: NEW_TEMPLATE })
  })

  it('leaves an edited bot from a template that never changed alone', async () => {
    const bot = testBot({ template: 'release-watcher', instructions: 'my own release rules' })
    world = await createSoulWorld([bot])
    await world.ensureHome(bot)
    await migrate()
    expect(await world.soul.pending(bot)).toBeNull()
    expect(world.store.getBot(bot.id)?.instructions).toBe('my own release rules')
    expect(world.store.getSetting(`template-migrated:${bot.id}`)).toBeUndefined()
  })

  it('does nothing on a second run', async () => {
    const bot = await oldShepherd('my own Shepherd rules')
    await migrate()
    const pending = await world.soul.pending(bot)
    await world.soul.discard(bot.id, pending?.hash ?? '')
    await migrate()
    expect(await world.soul.pending(bot)).toBeNull()
    expect(world.store.getBot(bot.id)?.instructions).toBe('my own Shepherd rules')
  })
})
