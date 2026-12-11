import { readFile, rm, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { BOT_INSTRUCTIONS_MAX } from '../../shared/bots/bot-limits'
import { soulHash, soulText } from './bot-home'
import { BotSoulError } from './bot-soul'
import {
  createSoulWorld,
  SOUL_MARKER_PREFIX,
  testBot,
  type SoulWorld
} from './bot-soul.test-fixture'

const bot = testBot()
const EDITED = 'idle 15 minutes, at most 2 nudges'
let world: SoulWorld

afterEach(async () => {
  await rm(world.profileDirectory, { recursive: true, force: true })
})

async function started(): Promise<SoulWorld> {
  world = await createSoulWorld([bot])
  await world.ensureHome(bot)
  return world
}

async function soulFile(): Promise<string> {
  return readFile(world.soulPath(bot.id), 'utf8')
}

async function edit(text: string): Promise<void> {
  await writeFile(world.soulPath(bot.id), `# Shepherd\n\n${text}\n`, 'utf8')
}

async function soulError(promise: Promise<unknown>): Promise<BotSoulError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof BotSoulError)) {
    throw new Error(`expected a BotSoulError, got ${String(error)}`)
  }
  return error
}

describe('SOUL.md edits wait for you (SC-17)', () => {
  it('shows a disk edit as pending, keeps it through a restart, and leaves the instructions alone', async () => {
    await started()
    await edit(EDITED)
    const pending = await world.soul.pending(world.store.getBot(bot.id) ?? bot)
    expect(pending).toMatchObject({ current: bot.instructions, proposed: EDITED, error: null })

    await world.ensureHome(world.store.getBot(bot.id) ?? bot)
    expect(await soulFile()).toBe(`# Shepherd\n\n${EDITED}\n`)
    expect(world.store.getBot(bot.id)?.instructions).toBe(bot.instructions)
  })

  it('treats a file from before the marker as its own: seeds the marker, shows nothing pending', async () => {
    world = await createSoulWorld([bot])
    await world.ensureHome(bot)
    world.store.deleteSetting(`${SOUL_MARKER_PREFIX}${bot.id}`)
    await edit(EDITED)
    expect(await world.soul.pending(bot)).toBeNull()

    await world.ensureHome(bot)
    expect(await soulFile()).toBe(soulText(bot))
    expect(world.marker.get(bot.id)).toBe(soulHash(soulText(bot)))
    await world.runtime.update(bot.id, { instructions: 'confirmed text' })
    expect(await soulFile()).toBe(soulText({ ...bot, instructions: 'confirmed text' }))
  })

  it('reclaims a file that already says the instructions and repairs a stale marker', async () => {
    await started()
    world.marker.set(bot.id, 'stale')
    await writeFile(
      world.soulPath(bot.id),
      `#   Renamed heading\n\n  ${bot.instructions}\n\n`,
      'utf8'
    )
    expect(await world.soul.pending(bot)).toBeNull()
    await world.ensureHome(bot)
    expect(await soulFile()).toBe(soulText(bot))
    expect(world.marker.get(bot.id)).toBe(soulHash(soulText(bot)))
  })
})

describe('Apply change (SC-18)', () => {
  it('makes the edit the instructions, lands SOUL.md canonically and records you confirmed it', async () => {
    await started()
    await writeFile(world.soulPath(bot.id), `# Old name\n${EDITED}\n\n`, 'utf8')
    const pending = await world.soul.pending(bot)
    const applied = await world.soul.apply(bot.id, pending?.hash ?? '')

    expect(applied.instructions).toBe(EDITED)
    expect(await soulFile()).toBe(soulText(applied))
    expect(world.marker.get(bot.id)).toBe(soulHash(soulText(applied)))
    expect(await world.soul.pending(applied)).toBeNull()
    expect(world.logs.filter((row) => row.event === 'updated')).toEqual([
      expect.objectContaining({ fields: ['instructions'], by: 'owner', via: 'soul-apply' })
    ])

    await world.runtime.update(bot.id, { instructions: 'later confirmed text' })
    expect(await soulFile()).toBe(soulText({ ...bot, instructions: 'later confirmed text' }))
  })

  it('keeps an edit made after the check pending against the new instructions', async () => {
    await started()
    await edit(EDITED)
    const hash = (await world.soul.pending(bot))?.hash ?? ''
    const update = world.runtime.update.bind(world.runtime)
    world.runtime.update = async (botId, patch, record) => {
      await edit('a newer edit from an agent')
      return update(botId, patch, record)
    }
    const applied = await world.soul.apply(bot.id, hash)
    expect(applied.instructions).toBe(EDITED)
    expect(await world.soul.pending(applied)).toMatchObject({
      current: EDITED,
      proposed: 'a newer edit from an agent'
    })
  })

  it('refuses a stale hash and text over the limit', async () => {
    await started()
    await edit(EDITED)
    expect((await soulError(world.soul.apply(bot.id, 'f'.repeat(64)))).code).toBe('soul_changed')

    await edit('x'.repeat(BOT_INSTRUCTIONS_MAX + 1))
    const pending = await world.soul.pending(bot)
    expect(pending?.error).toBe('too-long')
    expect((await soulError(world.soul.apply(bot.id, pending?.hash ?? ''))).code).toBe(
      'soul_invalid'
    )
    expect(world.store.getBot(bot.id)?.instructions).toBe(bot.instructions)
  })
})

describe('Discard (SC-19)', () => {
  it('restores SOUL.md to the instructions and clears the pending change', async () => {
    await started()
    await edit(EDITED)
    const pending = await world.soul.pending(bot)
    await world.soul.discard(bot.id, pending?.hash ?? '')
    expect(await soulFile()).toBe(soulText(bot))
    expect(await world.soul.pending(bot)).toBeNull()
    expect(world.store.getBot(bot.id)?.instructions).toBe(bot.instructions)
    expect(world.logs.at(-1)).toMatchObject({ event: 'soul-discarded', by: 'owner' })
  })
})
