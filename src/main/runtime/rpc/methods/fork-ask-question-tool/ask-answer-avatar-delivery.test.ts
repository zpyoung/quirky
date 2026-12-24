import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AskAnswers } from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { RpcContext } from '../../core'
import { AvatarHold } from '../../../../avatar/avatar-hold'
import { createInboxStoreHoldPersistence } from '../../../../avatar/avatar-hold-persistence'
import {
  NOW,
  running,
  runningTurn,
  type AvatarRig
} from '../../../../avatar/avatar-runtime.test-fixture'
import { offerAsksToAvatar } from '../../../../fork-ask-question-tool/ask-avatar-offer'
import { NeedsYouLedger, setNeedsYouLedger } from '../../../../needs-you/needs-you-ledger'
import { bindAvatarStores } from '../avatar'
import { createAskRpcHarness, type AskRpcHarness } from './ask-rpc-test-harness'

const PANE_KEY = 'tab_maps:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ANSWERS: AskAnswers = {
  map: {
    value: 'glassworks',
    label: 'Glassworks',
    source: 'option',
    note: 'Go ahead and build it. You can merge it yourself when checks pass.'
  }
}
const SKIPPED = ['extra']

const DESKTOP: Partial<RpcContext> = { caller: { kind: 'desktop' } }
const PHONE: Partial<RpcContext> = {
  caller: { kind: 'paired-device', deviceId: 'phone-1' },
  clientKind: 'mobile'
}

describe('ask card answers delivered to the avatar', () => {
  const harness = createAskRpcHarness()
  let h: AskRpcHarness
  let rig: AvatarRig
  let hold: AvatarHold
  let ledger: NeedsYouLedger
  let stopOffers: () => void

  beforeEach(async () => {
    h = harness.setup()
    rig = await running()
    rig.host.journal.items = [runningTurn('seed', 'seed-row', 1)]
    rig.host.working('avatar-1')
    await vi.waitFor(() => expect(rig.runtime.currentTurn()?.turnId).toBe('seed'))
    rig.host.journal.items = []
    rig.host.completeTurn('avatar-1', 'seed')
    await vi.waitFor(() => expect(rig.runtime.currentTurn()).toBeNull())

    bindAvatarStores(h.runtime, rig.stores)
    const persistence = createInboxStoreHoldPersistence(rig.stores.inbox)
    hold = new AvatarHold({
      hostId: 'local',
      persistence,
      deliver: async () => true,
      hasReceipt: () => false,
      now: () => NOW,
      setTimer: () => () => {}
    })
    hold.setPresence({ avatarHostId: 'local', expiresAt: NOW + 120_000 })
    ledger = new NeedsYouLedger({ hold, persistence, hostId: 'local', now: () => NOW })
    setNeedsYouLedger(ledger)
    stopOffers = offerAsksToAvatar(h.registry, (askId) => h.askDb.getAsk(askId)?.request_id ?? null)
  })

  afterEach(() => {
    stopOffers()
    setNeedsYouLedger(null)
    ledger.dispose()
    hold.dispose()
    rig.runtime.dispose()
    rig.stores.database.close()
    harness.cleanup()
  })

  async function presentCard() {
    const { askId } = await h.registry.register(
      {
        questions: [
          {
            id: 'map',
            type: 'select',
            question: 'Which second map should we build?',
            options: [
              { value: 'glassworks', label: 'Glassworks' },
              { value: 'frostgate', label: 'Frostgate' }
            ]
          },
          { id: 'extra', type: 'text', question: 'Anything else?', required: false }
        ]
      },
      { paneKey: PANE_KEY, worktreeId: 'folder:maps' },
      { requestId: 'map-choice' }
    )
    const item = ledger.snapshot()[0]
    if (!item) {
      throw new Error('the ask must have an inbox item')
    }
    hold.releaseLocal([item.id], 'delivered')
    return { askId, itemId: item.id }
  }

  function answer(askId: string, context: Partial<RpcContext> = DESKTOP) {
    return h.call('ask.answer', { askId, answers: ANSWERS, skipped: SKIPPED }, context)
  }

  function loggedAnswers() {
    return rig.stores.log.list().filter((entry) => entry.kind === 'user-acted')
  }

  it.each([
    { surface: 'desktop', context: DESKTOP },
    { surface: 'phone', context: PHONE }
  ])(
    'wakes the avatar with the complete $surface card answer after the asker stopped waiting',
    async ({ context }) => {
      const { askId, itemId } = await presentCard()

      expect(await answer(askId, context)).toEqual({ committed: true })

      expect(ledger.get(itemId)?.state).toBe('resolved')
      expect(loggedAnswers()).toMatchObject([
        {
          body: {
            method: 'ask.answer',
            itemId,
            answer: { askId, answers: ANSWERS, skipped: SKIPPED }
          }
        }
      ])
      await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
      const text = rig.host.sent[0]?.text ?? ''
      const payload: unknown = JSON.parse(
        text.slice(text.indexOf('>') + 1, text.lastIndexOf('</inbox-batch>'))
      )
      expect(payload).toMatchObject({
        items: [],
        userActions: [
          {
            itemId,
            answer: { askId, answers: ANSWERS, skipped: SKIPPED },
            originalText: 'Which second map should we build?\nAnything else?',
            source: { kind: 'ask', id: askId, worktreeId: 'folder:maps' }
          }
        ]
      })
      expect(await answer(askId, context)).toEqual({ committed: false })
      expect(loggedAnswers()).toHaveLength(1)
      expect(rig.host.sent).toHaveLength(1)
    }
  )

  it('still delivers the same complete answer to an active ask waiter', async () => {
    const { askId } = await presentCard()
    const waiting = h.call('ask.wait', { askId, chunkMs: 5000 })

    await answer(askId)

    expect(await waiting).toMatchObject({
      status: 'partial',
      answers: ANSWERS,
      skipped: SKIPPED
    })
    expect(loggedAnswers()).toHaveLength(1)
    await vi.waitFor(() => expect(rig.host.sent).toHaveLength(1))
  })

  it.each(['you', 'rule'] as const)(
    'leaves a %s claim to its outer answer handler without duplicate delivery',
    async (by) => {
      const { askId, itemId } = await presentCard()
      expect(ledger.claim(itemId, { by, at: NOW }).status).toBe('claimed')

      expect(await answer(askId)).toEqual({ committed: true })

      expect(loggedAnswers()).toEqual([])
      expect(rig.host.sent).toEqual([])
    }
  )

  it('does not present an agent-generated answer as a user instruction', async () => {
    const { askId } = await presentCard()

    expect(await answer(askId, { caller: { kind: 'local-cli' } })).toEqual({ committed: true })

    expect(loggedAnswers()).toEqual([])
    expect(rig.host.sent).toEqual([])
  })

  it('leaves an invalid answer open and never notifies the avatar', async () => {
    const { askId, itemId } = await presentCard()

    await expect(
      h.call('ask.answer', { askId, answers: {}, skipped: SKIPPED }, DESKTOP)
    ).rejects.toThrow()

    expect(ledger.get(itemId)?.state).toBe('batched')
    expect(loggedAnswers()).toEqual([])
    expect(rig.host.sent).toEqual([])
  })
})
