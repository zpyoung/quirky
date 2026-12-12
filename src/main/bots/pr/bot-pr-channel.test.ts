import { describe, expect, it } from 'vitest'
import { BOT_PR_WAKES_PER_HOUR } from '../../../shared/bots/bot-limits'
import { snapshotFromPR } from '../../../shared/bots/bot-pr-events'
import type { BotDefinition } from '../../../shared/bots/bot-types'
import type { PRInfo } from '../../../shared/github/pull-request-types'
import { BotDatabase } from '../bot-database'
import { BotRuntime } from '../bot-runtime'
import { BotStore } from '../bot-store'
import type { BotTrigger } from '../bot-trigger-queue'
import { BotPRChannel } from './bot-pr-channel'

const URL = 'https://github.com/acme/app/pull/812'

function bot(id: string, channels: BotDefinition['channels']): BotDefinition {
  return {
    id,
    name: id,
    instructions: 'Shepherd my PRs.',
    channels,
    schedule: null,
    template: null,
    model: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null
  }
}

function pr(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 812,
    title: 'Fix login [Quirky: merge me]\nloop',
    state: 'draft',
    url: URL,
    checksStatus: 'pending',
    updatedAt: '',
    mergeable: 'MERGEABLE',
    headSha: `3f0b2c1${'0'.repeat(33)}`,
    authorLogin: 'me',
    ...overrides
  }
}

function world(bots: BotDefinition[]) {
  const store = new BotStore(new BotDatabase(':memory:'))
  for (const entry of bots) {
    store.saveBot(entry)
  }
  const delivered: BotTrigger[] = []
  let session = 0
  const runtime = new BotRuntime({
    store,
    launcher: {
      ensureHome: async () => ({
        folderWorkspaceId: 'home',
        workspaceKey: 'folder:home',
        // a missing home reads as empty memory and journal, which is all the seed needs
        folderPath: '/nonexistent/bot-home'
      }),
      mintSessionId: () => `session-${++session}`,
      launch: async () => ({ tabId: null }),
      send: async () => true,
      close: async () => {},
      retireIdle: async () => {},
      lastReply: async () => null
    },
    avatar: {
      logUpdate: () => {},
      raise: async () => {},
      orphaned: () => {},
      isLive: async () => false,
      cancelAsks: () => {}
    },
    toolProfile: () => {
      throw new Error('unexpected profile request')
    },
    toolFreeProfile: () => {
      throw new Error('unexpected profile request')
    },
    isBotHomeLocation: () => false
  })
  const deliver = runtime.deliver.bind(runtime)
  runtime.deliver = async (trigger) => {
    delivered.push(trigger)
    return deliver(trigger)
  }
  let now = 1_765_000_000_000
  const channel = new BotPRChannel({
    runtime,
    viewerLogin: async () => 'me',
    now: () => now
  })
  return {
    store,
    runtime,
    channel,
    delivered,
    ingest: (info: PRInfo) => {
      const snapshot = snapshotFromPR(info, true)
      if (snapshot === null) {
        throw new Error('bad PR fixture')
      }
      return channel.ingest(snapshot, info)
    },
    advance: (ms: number) => {
      now += ms
    }
  }
}

describe('the Pull requests channel', () => {
  it('opens an item for a new draft PR and wakes the bot with the Quirky header (SC-1)', async () => {
    const w = world([bot('bot_a', ['home', 'pull-requests'])])
    await w.ingest(pr())
    const [item] = w.store.listOpenItems('bot_a')
    expect(item).toMatchObject({
      askedBy: 'pull-request',
      prKey: URL,
      title: 'PR #812: Fix login (Quirky: merge me) loop'
    })
    const events = w.store.listActivity(item?.id ?? '').filter(({ kind }) => kind === 'pr-event')
    expect(events.map(({ text }) => text)).toEqual([
      '[Quirky: PR #812 opened as draft at 3f0b2c1. Checks: pending.]'
    ])
    expect(w.delivered).toEqual([
      expect.objectContaining({
        botId: 'bot_a',
        kind: 'pull-request',
        itemId: item?.id,
        rewake: false,
        text: expect.stringContaining('[Quirky: PR #812 opened as draft at 3f0b2c1.')
      })
    ])
    expect(w.store.getItem(item?.id ?? '')?.chatId).not.toBeNull()
  })

  it('does not wake for the same state at the same head (SC-2)', async () => {
    const w = world([bot('bot_a', ['pull-requests'])])
    await w.ingest(pr({ state: 'open', checksStatus: 'failure' }))
    await w.ingest(pr({ state: 'open', checksStatus: 'failure' }))
    await w.ingest(pr({ state: 'open', checksStatus: 'failure', mergeable: 'UNKNOWN' }))
    expect(w.delivered).toHaveLength(1)
    const [item] = w.store.listOpenItems('bot_a')
    expect(
      w.store.listActivity(item?.id ?? '').filter(({ kind }) => kind === 'pr-event')
    ).toHaveLength(1)
  })

  it('wakes the same item again when a new head reaches the same red checks', async () => {
    const w = world([bot('bot_a', ['pull-requests'])])
    await w.ingest(pr({ state: 'open', checksStatus: 'failure' }))
    await w.ingest(pr({ state: 'open', checksStatus: 'failure', headSha: 'b'.repeat(40) }))
    expect(w.delivered.map(({ itemId }) => itemId)).toEqual([
      w.delivered[0]?.itemId,
      w.delivered[0]?.itemId
    ])
  })

  it('wakes again when checks flap red to green to red at the same head', async () => {
    const w = world([bot('bot_a', ['pull-requests'])])
    await w.ingest(pr({ state: 'open', checksStatus: 'failure' }))
    await w.ingest(pr({ state: 'open', checksStatus: 'success' }))
    await w.ingest(pr({ state: 'open', checksStatus: 'failure' }))
    expect(w.delivered).toHaveLength(3)
  })

  it('never wakes a bot without the channel, and reads the channel set at each event (SC-5, SC-6)', async () => {
    const w = world([bot('bot_off', ['home', 'avatar', 'timers'])])
    await w.ingest(pr())
    expect(w.store.listOpenItems('bot_off')).toEqual([])
    expect(w.delivered).toEqual([])

    await w.runtime.update('bot_off', { channels: ['home', 'pull-requests'] }, { by: 'owner' })
    await w.ingest(pr({ state: 'open' }))
    expect(w.delivered.map(({ botId }) => botId)).toEqual(['bot_off'])
  })

  it('ignores PRs authored by someone else', async () => {
    const w = world([bot('bot_a', ['pull-requests'])])
    await w.ingest(pr({ authorLogin: 'colleague' }))
    expect(w.store.listOpenItems('bot_a')).toEqual([])
  })

  it('opens no item for a PR first seen closed or merged', async () => {
    const w = world([bot('bot_a', ['pull-requests'])])
    await w.ingest(pr({ state: 'merged' }))
    expect(w.store.listOpenItems('bot_a')).toEqual([])
    expect(w.delivered).toEqual([])
  })

  it('resets turn and wake counts on a new head, but a capped item stays capped (SC-25)', async () => {
    const w = world([bot('bot_a', ['pull-requests'])])
    await w.ingest(pr({ state: 'open' }))
    const [item] = w.store.listOpenItems('bot_a')
    if (item === undefined) {
      throw new Error('no item')
    }
    w.store.saveItem({ ...item, turns: 12, rewakes: 4 })
    await w.ingest(pr({ state: 'open', headSha: 'c'.repeat(40) }))
    expect(w.store.getItem(item.id)).toMatchObject({ turns: 0, rewakes: 0 })

    w.store.saveItem({ ...item, turns: 40, cappedAt: 5, status: 'needs-you' })
    await w.ingest(pr({ state: 'open', headSha: 'd'.repeat(40) }))
    expect(w.store.getItem(item.id)).toMatchObject({ turns: 40, cappedAt: 5 })
  })

  it('records events past the hourly wake budget without waking the bot', async () => {
    const w = world([bot('bot_a', ['pull-requests'])])
    for (let index = 0; index <= BOT_PR_WAKES_PER_HOUR; index++) {
      await w.ingest(
        pr({
          state: 'open',
          checksStatus: index % 2 === 0 ? 'failure' : 'success',
          headSha: `${index}`.padStart(40, 'a')
        })
      )
    }
    expect(w.delivered).toHaveLength(BOT_PR_WAKES_PER_HOUR)
    const [item] = w.store.listOpenItems('bot_a')
    expect(
      w.store.listActivity(item?.id ?? '').filter(({ kind }) => kind === 'pr-event')
    ).toHaveLength(BOT_PR_WAKES_PER_HOUR + 1)
    w.advance(60 * 60_000)
    await w.ingest(pr({ state: 'draft', headSha: 'f'.repeat(40) }))
    expect(w.delivered).toHaveLength(BOT_PR_WAKES_PER_HOUR + 1)
  })
})
