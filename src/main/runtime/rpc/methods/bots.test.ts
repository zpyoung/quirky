import { rm, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bindBotServices, type BotServices } from '../../../bots/bot-services'
import { createSoulWorld, testBot, type SoulWorld } from '../../../bots/bot-soul.test-fixture'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcContext } from '../core'
import { BOT_METHODS } from './bots'
import { BOT_SOUL_METHODS } from './bots-soul'

const DESKTOP = { caller: { kind: 'desktop' } } as const
const bot = testBot()

describe('bot settings methods', () => {
  let runtime: QuirkyRuntimeService
  let world: SoulWorld

  async function call(
    name: string,
    params: Record<string, unknown>,
    context: Partial<RpcContext> = DESKTOP
  ) {
    const method = [...BOT_METHODS, ...BOT_SOUL_METHODS].find(
      (candidate) => candidate.name === name
    )
    if (!method?.params) {
      throw new Error(`Method not found: ${name}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: params were parsed by this method's own schema.
    return method.handler(method.params.parse(params) as never, { runtime, ...context })
  }

  beforeEach(async () => {
    runtime = new QuirkyRuntimeService()
    world = await createSoulWorld([bot])
    await world.ensureHome(bot)
    const services: Pick<BotServices, 'runtime' | 'soul' | 'soulPath'> = {
      runtime: world.runtime,
      soul: world.soul,
      soulPath: world.soulPath
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only runtime, soul and soulPath.
    bindBotServices(runtime, services as BotServices)
  })
  afterEach(async () => {
    bindBotServices(runtime, null)
    await rm(world.profileDirectory, { recursive: true, force: true })
  })

  it('records a channel switch from Settings as made by you, for the next PR event (SC-6)', async () => {
    await call('bots.update', { botId: bot.id, channels: ['home', 'pull-requests'] })
    expect(world.store.getBot(bot.id)?.channels).toEqual(['home', 'pull-requests'])
    expect(world.logs.at(-1)).toMatchObject({
      event: 'updated',
      fields: ['channels'],
      by: 'owner'
    })
  })

  it('applies and discards a pending SOUL.md change only for you, by the hash you saw', async () => {
    await writeFile(world.soulPath(bot.id), '# Shepherd\n\nidle 15 minutes\n', 'utf8')
    const pending = await world.soul.pending(bot)
    await expect(
      call(
        'bots.soulApply',
        { botId: bot.id, hash: pending?.hash },
        { caller: { kind: 'local-cli' } }
      )
    ).rejects.toMatchObject({ code: 'unauthorized' })
    await expect(
      call('bots.soulApply', { botId: bot.id, hash: 'a'.repeat(64) })
    ).rejects.toMatchObject({ code: 'conflict', reason: 'soul_changed' })

    const applied = await call('bots.soulApply', { botId: bot.id, hash: pending?.hash })
    expect(applied).toMatchObject({ bot: { instructions: 'idle 15 minutes' } })
    await expect(
      call('bots.soulDiscard', { botId: bot.id, hash: pending?.hash })
    ).rejects.toMatchObject({ code: 'conflict' })
  })
})
