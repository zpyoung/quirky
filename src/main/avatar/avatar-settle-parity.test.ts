import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem, InboxItemKind } from '../../shared/avatar/avatar-types'
import { REMOTE_HOST } from './avatar-gate.test-fixture'
import { AvatarSettlement, AvatarSettlementError } from './avatar-settle'
import {
  SETTLED_KINDS,
  createSettlementHarness,
  type RecordingRunner,
  type SettlementHarness
} from './avatar-settle.test-fixture'
import type { AvatarStores } from './avatar-stores'

let harness: SettlementHarness
let stores: AvatarStores
let runner: RecordingRunner
let settlement: AvatarSettlement

beforeEach(() => {
  harness = createSettlementHarness()
  stores = harness.stores
  runner = harness.runner
  settlement = harness.settlement
})

function confirmedRule(coversKinds: InboxItemKind[] = SETTLED_KINDS): string {
  return harness.confirmedRule(coversKinds)
}

async function settleError(itemId: string, ruleId: string, answer: object): Promise<unknown> {
  return harness.settleError(itemId, ruleId, answer)
}

function save(overrides: Partial<InboxItem> & Pick<InboxItem, 'kind' | 'holdKey'>): InboxItem {
  return harness.save(overrides)
}

describe('settlement parity across surfaces', () => {
  it('refuses to settle kinds no settlement can action, before any claim or call', async () => {
    const ruleId = confirmedRule(['approval', 'chat-prompt', 'permission', 'reopened'])
    const refused = [
      save({ kind: 'approval', holdKey: 'approval:local:ask_1' }),
      save({ kind: 'chat-prompt', holdKey: 'chat-prompt:sess_1:prompt_1' }),
      save({ kind: 'permission', holdKey: 'permission:pane_1:1' }),
      save({ kind: 'reopened', holdKey: 'reopened:itm_0' })
    ]
    for (const item of refused) {
      expect(await settleError(item.id, ruleId, { optionId: 'yes' })).toMatchObject({
        code: 'avatar_cannot_settle',
        detail: { reason: 'kind-is-yours' }
      })
      const stored = stores.inbox.get(item.id)
      expect(stored).toMatchObject({ state: 'held' })
      expect(stored?.resolution).toBeUndefined()
    }
    expect(runner.calls).toEqual([])
  })

  it('keeps never-settleable kinds out of a judgment rule the avatar proposes', async () => {
    await settlement.run(
      'avatar_rule_add',
      {
        text: 'answer routine prompts',
        kind: 'judgment',
        scope: { kind: 'global', id: null },
        coversKinds: ['approval', 'ask', 'permission']
      },
      { sessionId: 's', turn: null }
    )
    expect(stores.rules.listLive().at(-1)?.coversKinds).toEqual(['ask'])
  })

  it('refuses an owner answer another answer already claimed, without running the action again', async () => {
    const saved = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    stores.inbox.transition([saved.id], ['held'], (current) => ({
      ...current,
      resolution: { by: 'you', reason: 'answered', at: 1 }
    }))
    const error = await settlement
      .answer({ itemId: saved.id, optionId: 'keep' }, runner.run)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AvatarSettlementError)
    expect(error instanceof AvatarSettlementError ? error.code : null).toBe('item_state')
    expect(runner.calls).toEqual([])
    expect(stores.inbox.get(saved.id)).toMatchObject({
      state: 'held',
      resolution: { by: 'you', at: 1 }
    })
  })

  it('honours the Needs you ledger claim for needsYou.answer and keeps its stamp', async () => {
    const saved = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    stores.inbox.transition([saved.id], ['held'], (current) => ({
      ...current,
      resolution: { by: 'you', surface: 'desktop', answerLabel: 'Keep', reason: 'answered', at: 1 }
    }))
    const result = await settlement.answer({ itemId: saved.id, optionId: 'keep' }, runner.run)
    expect(result.item).toMatchObject({
      state: 'resolved',
      resolution: { by: 'you', surface: 'desktop', answerLabel: 'Keep', at: 1 }
    })
    expect(runner.actions()).toEqual(['ask.answer'])
  })

  it('refuses an answer over a cancel claim, which is not an answer claim', async () => {
    const saved = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    stores.inbox.transition([saved.id], ['held'], (current) => ({
      ...current,
      resolution: { by: 'you', surface: 'desktop', reason: 'withdrawn', at: 1 }
    }))
    const error = await settlement
      .answer({ itemId: saved.id, optionId: 'keep' }, runner.run)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AvatarSettlementError)
    expect(error instanceof AvatarSettlementError ? error.code : null).toBe('item_state')
    expect(runner.calls).toEqual([])
    expect(stores.inbox.get(saved.id)?.state).toBe('held')
  })

  it.each([
    ['permission', 'permission:pane_1:1'],
    ['chat-prompt', 'chat-prompt:sess_1:prompt_1']
  ] as const)('answers a %s only at its source, before any claim', async (kind, holdKey) => {
    const saved = save({ kind, holdKey, state: 'direct' })
    const error = await settlement
      .answer({ itemId: saved.id, text: 'yes' }, runner.run)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AvatarSettlementError)
    expect(error instanceof AvatarSettlementError ? error.code : null).toBe('item_answer_on_source')
    expect(runner.calls).toEqual([])
    const stored = stores.inbox.get(saved.id)
    expect(stored).toMatchObject({ state: 'direct' })
    expect(stored?.resolution).toBeUndefined()
  })

  it('never synthesizes a watcher approval from an empty answer', async () => {
    const saved = save({ kind: 'heimdall-approval', holdKey: 'heimdall:w_1:esc_1' })
    const error = await settlement
      .answer({ itemId: saved.id }, runner.run)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AvatarSettlementError)
    expect(runner.calls.filter((call) => call.method === 'heimdall:command')).toEqual([])
    expect(runner.actions()).toEqual([])
    const stored = stores.inbox.get(saved.id)
    expect(stored).toMatchObject({ state: 'held' })
    expect(stored?.resolution ?? null).toBeNull()
  })

  it('reports the ending the source made while a settlement action ran, without logging a settle', async () => {
    const saved = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    const racing = new AvatarSettlement({
      stores,
      rpc: {
        call: async (hostId: string, method: string, params: unknown) => {
          if (method === 'ask.answer') {
            stores.inbox.transition([saved.id], ['held'], (current) => ({
              ...current,
              state: 'resolved',
              resolution: { by: 'source', at: 2 }
            }))
          }
          return runner.run(hostId, method, params)
        },
        isPairedHost: () => true,
        pairedHostIds: () => [REMOTE_HOST]
      },
      hold: { release: vi.fn(async () => ({ items: [] })) }
    })
    const result = await racing.run(
      'avatar_settle',
      { itemId: saved.id, ruleId: confirmedRule(), answer: { optionId: 'keep' } },
      { sessionId: 's', turn: null }
    )
    expect(result).toMatchObject({
      item: { state: 'resolved', resolution: { by: 'source', at: 2 } }
    })
    expect(stores.log.list().map((entry) => entry.kind)).toEqual([])
  })
})
