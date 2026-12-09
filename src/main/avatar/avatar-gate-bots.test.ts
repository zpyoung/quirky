import { describe, expect, it } from 'vitest'
import { avatarTargetKey, type AvatarTarget } from '../../shared/avatar/avatar-types'
import type { BotSessionRole } from '../../shared/bots/bot-types'
import { AvatarGateError } from './avatar-gate'
import type { GateBotPort } from './avatar-gate-bots'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { BILLING_WORKTREE, createGateHarness } from './avatar-gate.test-fixture'

const BOT_SESSION = 'bot-session'

async function gateError(promise: Promise<unknown>): Promise<AvatarGateError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof AvatarGateError)) {
    throw new Error(`expected an AvatarGateError, got ${String(error)}`)
  }
  return error
}

// a registry of one bot session; `owned` stands in for the targets the bot started
function botPort(options: { paused?: boolean; owned?: AvatarTarget[] } = {}): GateBotPort & {
  ran: { verb: string; args: unknown }[]
} {
  const role: BotSessionRole = { botId: 'bot_shepherd', chatId: 'bchat_1', origin: 'owner' }
  const owned = new Set((options.owned ?? []).map((target) => avatarTargetKey(target)))
  const ran: { verb: string; args: unknown }[] = []
  return {
    ran,
    roleOf: (sessionId) => (sessionId === BOT_SESSION ? role : null),
    isRunnable: () => options.paused !== true,
    botName: () => 'Shepherd',
    ownsTarget: (_botId, target) => owned.has(avatarTargetKey(target)),
    touchTarget: (_botId, target) => {
      owned.add(avatarTargetKey(target))
    },
    run: async (verb, args) => {
      ran.push({ verb, args })
      return { ok: true }
    }
  }
}

const billingLoop: AvatarTarget = {
  kind: 'loop',
  id: 'loop-billing',
  hostId: AVATAR_LOCAL_HOST_ID,
  repoId: null
}

describe('the gate with bot sessions', () => {
  it('refuses a session the bot registry does not list, even the avatar', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    const error = await gateError(
      harness.gate.invoke('avatar-session', { verb: 'status.get', args: {} })
    )
    expect(error.code).toBe('caller_not_allowed')
    expect(harness.rpc.calls).toEqual([])
  })

  it('refuses verbs outside the bot catalog, such as settling or removing a worktree', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    for (const verb of ['avatar_settle', 'worktree.rm', 'bot_message', 'automation.create']) {
      const error = await gateError(harness.gate.invoke(BOT_SESSION, { verb, args: {} }))
      expect(error.code, verb).toBe('avatar_verb_refused')
    }
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('refuses every call while the bot is paused', async () => {
    const ports = botPort({ paused: true })
    const harness = createGateHarness(null, { bots: ports })
    const error = await gateError(
      harness.gate.invoke(BOT_SESSION, { verb: 'bot_item_list', args: {} })
    )
    expect(error.code).toBe('avatar_verb_refused')
    expect(ports.ran).toEqual([])
  })

  it('holds steering a loop the bot did not start, and steers its own loop without a hold', async () => {
    const stranger = createGateHarness(null, { bots: botPort() })
    await stranger.gate.invoke(BOT_SESSION, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'focus on the parser' }
    })
    expect(stranger.floor.holds.map((hold) => hold.reasons)).toEqual([['out-of-scope']])
    expect(stranger.floor.holds[0]?.summary.startsWith('Shepherd: ')).toBe(true)

    const own = createGateHarness(null, { bots: botPort({ owned: [billingLoop] }) })
    await own.gate.invoke(BOT_SESSION, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'focus on the parser' }
    })
    expect(own.floor.holds).toEqual([])
    expect(own.rpc.mutations().map((call) => call.method)).toEqual(['loops:steer'])
  })

  it('applies a rule scoped to the bot, and the avatar is not bound by it', async () => {
    const harness = createGateHarness(null, { bots: botPort({ owned: [billingLoop] }) })
    harness.stores.rules.add(
      {
        text: 'Shepherd never steers loops',
        kind: 'action',
        action: { verb: 'loops:steer', effect: 'refuse' },
        scope: { kind: 'bot', id: 'bot_shepherd' }
      },
      'user'
    )
    const error = await gateError(
      harness.gate.invoke(BOT_SESSION, {
        verb: 'loops:steer',
        args: { loopId: 'loop-billing', text: 'go' }
      })
    )
    expect(error.code).toBe('avatar_rule_refused')
    expect(harness.rpc.mutations()).toEqual([])
  })

  it('runs a bot verb through the bot port and logs it for the avatar', async () => {
    const ports = botPort()
    const harness = createGateHarness(null, { bots: ports })
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'bot_item_open',
      args: { title: 'PR 812: CI red' }
    })
    expect(ports.ran).toEqual([{ verb: 'bot_item_open', args: { title: 'PR 812: CI red' } }])
    expect(harness.stores.log.list().at(-1)?.body).toMatchObject({
      verb: 'bot_item_open',
      bot: 'bot_shepherd'
    })
  })

  it('holds stopping or pausing a loop the bot did not start', async () => {
    const harness = createGateHarness(null, { bots: botPort() })
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'loops:pause',
      args: { loopId: 'loop-billing' }
    })
    await harness.gate.invoke(BOT_SESSION, { verb: 'loops:stop', args: { loopId: 'loop-billing' } })
    expect(harness.floor.holds.map((hold) => hold.reasons)).toEqual([
      ['out-of-scope'],
      ['out-of-scope']
    ])
  })

  it('launches an agent into your worktree without a hold, but gains no rights there', async () => {
    const ports = botPort()
    const harness = createGateHarness(null, { bots: ports })
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'agent.launch',
      args: { worktree: BILLING_WORKTREE, agent: 'claude', prompt: 'fix the lint failure' }
    })
    expect(harness.floor.holds).toEqual([])
    expect(
      ports.ownsTarget('bot_shepherd', {
        kind: 'worktree',
        id: BILLING_WORKTREE,
        hostId: AVATAR_LOCAL_HOST_ID,
        repoId: null
      })
    ).toBe(false)
    await harness.gate.invoke(BOT_SESSION, {
      verb: 'loops:steer',
      args: { loopId: 'loop-billing', text: 'go' }
    })
    expect(harness.floor.holds.map((hold) => hold.reasons)).toEqual([['out-of-scope']])
  })
})
