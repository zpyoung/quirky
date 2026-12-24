import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  AVATAR_DELIVERY_DEADLINE_MS,
  type AvatarRule,
  type InboxItem,
  type InboxItemKind
} from '../../shared/avatar/avatar-types'
import { AvatarDatabase } from './avatar-database'
import { AvatarGateError } from './avatar-gate'
import { AvatarHold } from './avatar-hold'
import { createInboxStoreHoldPersistence } from './avatar-hold-persistence'
import { REMOTE_HOST, inboxItem } from './avatar-gate.test-fixture'
import type { AvatarItemActionRunner } from './avatar-item-actions'
import { NeedsYouLedger, setNeedsYouLedger } from '../needs-you/needs-you-ledger'
import { AvatarPass } from './avatar-pass'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { AvatarSettlement, AvatarSettlementError } from './avatar-settle'
import { createAvatarStores, type AvatarStores } from './avatar-stores'

type Call = { hostId: string; method: string; params: unknown }

const OWNER_FENCE = {
  executionHostId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceKey: 'local::w',
  revision: 2
}

/** Answers the reads settlement makes and records every call, reads included. */
function recordingRunner(): {
  calls: Call[]
  run: AvatarItemActionRunner
  actions: () => string[]
} {
  const calls: Call[] = []
  const run: AvatarItemActionRunner = async (hostId, method, params) => {
    calls.push({ hostId, method, params })
    switch (method) {
      case 'ask.snapshot':
        return {
          asks: [
            {
              askId: 'ask_1',
              spec: {
                questions: [
                  {
                    id: 'q',
                    type: 'select',
                    // an ask's options are keyed by value, as ask.snapshot sends them
                    options: [
                      { value: 'keep', label: 'Keep' },
                      { value: 'drop', label: 'Drop' }
                    ]
                  }
                ]
              }
            }
          ]
        }
      case 'ask.answer':
        return { committed: true }
      case 'heimdall:detail':
        return {
          watcher: { ownerFence: OWNER_FENCE },
          ledger: {
            entries: [
              {
                kind: 'escalation',
                escalationId: 'esc_1',
                approvalScope: { actionKind: 'merge', contentIdentity: 'sha', evidenceKey: 'ev' }
              }
            ]
          }
        }
      case 'loops:get':
        return { pauseReason: 'cap-iterations', config: { caps: { maxIterations: 10 } } }
      case 'project.list':
        return { projects: [{ id: 'proj-payments', sourceRepoIds: ['repo-billing'] }] }
      case 'worktree.show': {
        const worktree = z.object({ worktree: z.string() }).parse(params).worktree
        return { worktree: { id: worktree, repoId: worktree.split('::')[0] } }
      }
      default:
        return { ok: true }
    }
  }
  const actions = (): string[] =>
    calls
      .filter(
        (call) =>
          ![
            'ask.snapshot',
            'heimdall:detail',
            'status.get',
            'loops:get',
            'project.list',
            'worktree.show'
          ].includes(call.method)
      )
      .map((call) => call.method)
  return { calls, run, actions }
}

let stores: AvatarStores
let runner: ReturnType<typeof recordingRunner>
let releases: { itemIds: string[]; outcome: string }[]
let settlement: AvatarSettlement

beforeEach(() => {
  stores = createAvatarStores(new AvatarDatabase(':memory:'))
  runner = recordingRunner()
  releases = []
  settlement = new AvatarSettlement({
    stores,
    rpc: { call: runner.run, isPairedHost: () => true, pairedHostIds: () => [REMOTE_HOST] },
    hold: {
      release: vi.fn(async (itemIds: string[], outcome: string) => {
        releases.push({ itemIds, outcome })
        return { items: [] }
      })
    }
  })
})

const SETTLED_KINDS: InboxItemKind[] = [
  'ask',
  'heimdall-escalation',
  'loop-cap',
  'loop-paused',
  'failed'
]

function confirmedRule(coversKinds: InboxItemKind[] = SETTLED_KINDS): string {
  return stores.rules.add(
    {
      text: 'answer routine questions',
      kind: 'judgment',
      action: null,
      scope: { kind: 'global', id: null },
      coversKinds
    },
    'user'
  ).id
}

async function settleError(itemId: string, ruleId: string, answer: object): Promise<unknown> {
  return settlement
    .run('avatar_settle', { itemId, ruleId, answer }, { sessionId: 's', turn: null })
    .catch((caught: unknown) => caught)
}

function save(overrides: Partial<InboxItem> & Pick<InboxItem, 'kind' | 'holdKey'>): InboxItem {
  return stores.inbox.save(inboxItem(overrides))
}

const SETTLE_CASES: {
  item: Pick<InboxItem, 'kind' | 'holdKey'>
  answer: object
  actions: string[]
}[] = [
  {
    item: { kind: 'ask', holdKey: 'ask:local:ask_1' },
    answer: { optionId: 'keep' },
    actions: ['ask.answer']
  },
  {
    item: { kind: 'heimdall-escalation', holdKey: 'heimdall:w_1:esc_1' },
    answer: { text: 'retry once' },
    actions: ['heimdall:command']
  },
  {
    item: { kind: 'loop-cap', holdKey: 'loop:loop_1:cap-reached' },
    answer: { optionId: 'extend' },
    actions: ['loops:resume']
  },
  {
    item: { kind: 'loop-paused', holdKey: 'loop:loop_1:paused' },
    answer: { optionId: 'resume' },
    actions: ['loops:resume']
  },
  { item: { kind: 'failed', holdKey: 'automation:run_1' }, answer: { text: 'noted' }, actions: [] }
]

describe('avatar_settle', () => {
  for (const { item, answer, actions } of SETTLE_CASES) {
    it(`runs the ${item.kind} action locally, marks it settled and releases the hold`, async () => {
      const saved = save(item)
      const ruleId = confirmedRule()
      const result = await settlement.run(
        'avatar_settle',
        { itemId: saved.id, ruleId, answer },
        { sessionId: 's', turn: null }
      )
      expect(runner.actions()).toEqual(actions)
      expect(runner.calls.every((call) => call.hostId === AVATAR_LOCAL_HOST_ID)).toBe(true)
      expect(result).toMatchObject({ item: { state: 'settled', settledBy: { ruleId } } })
      expect(releases).toEqual([{ itemIds: [saved.id], outcome: 'settled' }])
      expect(stores.log.list().map((entry) => entry.kind)).toEqual(['settled-for-you'])
    })
  }

  it('refuses to settle an item you already claimed, without running its action', async () => {
    const saved = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    stores.inbox.transition([saved.id], ['held'], (current) => ({
      ...current,
      resolution: { by: 'you', reason: 'answered', at: 1 }
    }))
    expect(await settleError(saved.id, confirmedRule(), { optionId: 'keep' })).toMatchObject({
      code: 'avatar_cannot_settle',
      detail: { reason: 'item-not-open' }
    })
    expect(runner.actions()).toEqual([])
    expect(stores.inbox.get(saved.id)).toMatchObject({
      state: 'held',
      resolution: { by: 'you' }
    })
  })

  it('refuses your answer to an item the avatar is settling, and keeps the rule resolution', async () => {
    const saved = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    let answered: unknown
    const slowRun: AvatarItemActionRunner = async (hostId, method, params) => {
      if (method === 'ask.answer') {
        answered = await settlement
          .answer({ itemId: saved.id, optionId: 'drop' }, runner.run)
          .catch((caught: unknown) => caught)
      }
      return runner.run(hostId, method, params)
    }
    const slowSettlement = new AvatarSettlement({
      stores,
      rpc: { call: slowRun, isPairedHost: () => true, pairedHostIds: () => [REMOTE_HOST] },
      hold: { release: vi.fn(async () => ({ items: [] })) }
    })
    await slowSettlement.run(
      'avatar_settle',
      { itemId: saved.id, ruleId: confirmedRule(), answer: { optionId: 'keep' } },
      { sessionId: 's', turn: null }
    )
    expect(answered).toBeInstanceOf(AvatarSettlementError)
    expect(runner.actions()).toEqual(['ask.answer'])
    expect(stores.inbox.get(saved.id)).toMatchObject({
      state: 'settled',
      resolution: { by: 'rule' }
    })
  })

  it("answers a select ask with the chosen option's value and label", async () => {
    const saved = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    await settlement.run(
      'avatar_settle',
      { itemId: saved.id, ruleId: confirmedRule(), answer: { optionId: 'drop' } },
      { sessionId: 's', turn: null }
    )
    expect(runner.calls.find((call) => call.method === 'ask.answer')?.params).toEqual({
      askId: 'ask_1',
      answers: { q: { value: 'drop', label: 'Drop', source: 'option' } },
      skipped: []
    })
  })

  it('settles under a project rule only items whose repo, recorded or read from the worktree, is in that project', async () => {
    const ruleId = stores.rules.add(
      {
        text: 'resume payments loops',
        kind: 'judgment',
        action: null,
        scope: { kind: 'project', id: 'proj-payments' },
        coversKinds: ['loop-paused']
      },
      'user'
    ).id
    const loopIn = (holdKey: string, source: InboxItem['source']) =>
      save({ kind: 'loop-paused', holdKey, source })
    const byWorktree = loopIn('loop:loop_1:paused', {
      kind: 'loop',
      id: 'loop_1',
      worktreeId: 'repo-billing::/work/billing'
    })
    const byRepo = loopIn('loop:loop_2:paused', {
      kind: 'loop',
      id: 'loop_2',
      repoId: 'repo-billing'
    })
    const outside = loopIn('loop:loop_3:paused', {
      kind: 'loop',
      id: 'loop_3',
      worktreeId: 'repo-web::/work/web'
    })
    const settle = (itemId: string) =>
      settlement.run(
        'avatar_settle',
        { itemId, ruleId, answer: { optionId: 'resume' } },
        { sessionId: 's', turn: null }
      )

    await expect(settle(byWorktree.id)).resolves.toMatchObject({ item: { state: 'settled' } })
    await expect(settle(byRepo.id)).resolves.toMatchObject({ item: { state: 'settled' } })
    expect(await settleError(outside.id, ruleId, { optionId: 'resume' })).toMatchObject({
      code: 'avatar_cannot_settle',
      detail: { reason: 'rule-out-of-scope' }
    })
    expect(stores.inbox.get(outside.id)?.state).toBe('held')
  })

  it('grants more iterations for a loop that stopped at its iteration cap', async () => {
    const saved = save({ kind: 'loop-cap', holdKey: 'loop:loop_1:cap-reached' })
    await settlement.run(
      'avatar_settle',
      { itemId: saved.id, ruleId: confirmedRule(), answer: { text: '4' } },
      { sessionId: 's', turn: null }
    )
    expect(runner.calls.find((call) => call.method === 'loops:resume')?.params).toEqual({
      loopId: 'loop_1',
      addIterations: 4
    })
  })

  it('refuses a cap raise above the cap the loop was configured with', async () => {
    const saved = save({ kind: 'loop-cap', holdKey: 'loop:loop_1:cap-reached' })
    const error = await settleError(saved.id, confirmedRule(), { text: '100000' })
    expect(error).toMatchObject({
      code: 'avatar_cannot_settle',
      detail: { reason: 'raise-above-cap' }
    })
    expect(runner.actions()).toEqual([])
    expect(stores.inbox.get(saved.id)?.state).toBe('held')
  })

  it('lets a confirmed merge rule settle neither an ask nor a loop cap', async () => {
    const mergeWhenGreen = stores.rules.add(
      {
        text: 'merge when green',
        kind: 'action',
        action: { verb: 'hostedReview.merge', effect: 'allow' },
        scope: { kind: 'global', id: null }
      },
      'user'
    )
    const ask = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    const cap = save({ kind: 'loop-cap', holdKey: 'loop:loop_1:cap-reached' })
    for (const [item, answer] of [
      [ask, { optionId: 'keep' }],
      [cap, { text: '100000' }]
    ] as const) {
      expect(await settleError(item.id, mergeWhenGreen.id, answer)).toMatchObject({
        code: 'avatar_cannot_settle',
        detail: { reason: 'rule-does-not-cover' }
      })
    }
    expect(runner.calls).toEqual([])
  })

  it('lets a judgment rule settle only the kinds it covers', async () => {
    const loopsOnly = confirmedRule(['loop-paused'])
    const ask = save({ kind: 'ask', holdKey: 'ask:local:ask_1' })
    expect(await settleError(ask.id, loopsOnly, { optionId: 'keep' })).toMatchObject({
      detail: { reason: 'rule-does-not-cover' }
    })
    const paused = save({ kind: 'loop-paused', holdKey: 'loop:loop_1:paused' })
    await settlement.run(
      'avatar_settle',
      { itemId: paused.id, ruleId: loopsOnly, answer: {} },
      { sessionId: 's', turn: null }
    )
    expect(runner.actions()).toEqual(['loops:resume'])
  })

  it('forwards only the table action for remote ask, escalation and loop items', async () => {
    const ruleId = confirmedRule()
    for (const { item, answer } of SETTLE_CASES.slice(0, 4)) {
      const saved = save({ ...item, hostId: REMOTE_HOST })
      await settlement.run(
        'avatar_settle',
        { itemId: saved.id, ruleId, answer },
        { sessionId: 's', turn: null }
      )
    }
    expect(runner.calls.every((call) => call.hostId === REMOTE_HOST)).toBe(true)
    expect(runner.actions()).toEqual([
      'ask.answer',
      'heimdall:command',
      'loops:resume',
      'loops:resume'
    ])
    const escalation = runner.calls.find((call) => call.method === 'heimdall:command')
    expect(escalation?.params).toMatchObject({
      expectedOwner: OWNER_FENCE,
      command: { kind: 'answer-escalation', escalationId: 'esc_1', body: 'retry once' }
    })
  })

  it('SC-4: refuses floor items and your kinds, and runs nothing', async () => {
    const ruleId = confirmedRule()
    const refused: InboxItem[] = [
      save({ kind: 'ask', holdKey: 'ask:local:ask_1', floor: 'irreversible' }),
      save({ kind: 'workstream-decision', holdKey: 'wsdec:ws_1:dec_1' }),
      save({ kind: 'workstream-escalation', holdKey: 'wsesc:ask_2' }),
      save({ kind: 'heimdall-approval', holdKey: 'heimdall:w_1:esc_1', floor: null })
    ]
    for (const item of refused) {
      const error = await settlement
        .run(
          'avatar_settle',
          { itemId: item.id, ruleId, answer: { optionId: 'yes' } },
          { sessionId: 's', turn: null }
        )
        .catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(AvatarGateError)
      expect(error instanceof AvatarGateError ? error.code : null).toBe('avatar_cannot_settle')
    }
    expect(runner.calls).toEqual([])
    expect(refused.map((item) => stores.inbox.get(item.id)?.state)).toEqual([
      'held',
      'held',
      'held',
      'held'
    ])
  })

  it('keeps the rule on an item its source ended while the action ran', async () => {
    const saved = save({ kind: 'loop-paused', holdKey: 'loop:loop_1:paused' })
    const ruleId = confirmedRule()
    const ending = new AvatarSettlement({
      stores,
      rpc: {
        call: async (hostId, method, params) => {
          stores.inbox.transition([saved.id], ['held'], (current) => ({
            ...current,
            state: 'resolved'
          }))
          return runner.run(hostId, method, params)
        },
        isPairedHost: () => false,
        pairedHostIds: () => []
      },
      hold: { release: vi.fn(async () => ({ items: [] })) }
    })

    await ending.run(
      'avatar_settle',
      { itemId: saved.id, ruleId, answer: {} },
      { sessionId: 's', turn: null }
    )

    expect(stores.inbox.get(saved.id)).toMatchObject({ state: 'settled', settledBy: { ruleId } })
  })

  it('leaves the item as it was when the action fails', async () => {
    const saved = save({ kind: 'loop-paused', holdKey: 'loop:loop_1:paused' })
    const failing = new AvatarSettlement({
      stores,
      rpc: {
        call: async () => {
          throw new Error('loop service down')
        },
        isPairedHost: () => false,
        pairedHostIds: () => []
      },
      hold: { release: vi.fn(async () => ({ items: [] })) }
    })
    await expect(
      failing.run(
        'avatar_settle',
        { itemId: saved.id, ruleId: confirmedRule(), answer: {} },
        { sessionId: 's', turn: null }
      )
    ).rejects.toThrow('loop service down')
    expect(stores.inbox.get(saved.id)?.state).toBe('held')
  })
})

describe('a claimed item the hold delivers directly while its action is pending', () => {
  const NOW = Date.UTC(2026, 11, 8, 9, 0, 0)
  const LEASE_MS = AVATAR_DELIVERY_DEADLINE_MS * 4

  const DELIVERIES = [
    {
      name: 'hold deadline',
      deliver: (hold: AvatarHold) => {
        hold.setPresence({ avatarHostId: 'desktop', expiresAt: NOW + LEASE_MS })
        vi.advanceTimersByTime(AVATAR_DELIVERY_DEADLINE_MS + 1)
      }
    },
    { name: 'lease expiry', deliver: (hold: AvatarHold) => hold.setPresence(null) }
  ]

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function heldAsk(): { hold: AvatarHold; itemId: string } {
    const hold = new AvatarHold({
      hostId: AVATAR_LOCAL_HOST_ID,
      persistence: createInboxStoreHoldPersistence(stores.inbox),
      deliver: async () => true,
      hasReceipt: () => false,
      warn: () => {}
    })
    hold.start()
    hold.setPresence({ avatarHostId: 'desktop', expiresAt: NOW + LEASE_MS })
    hold.offer({
      kind: 'ask',
      source: { kind: 'ask', id: 'ask_1' },
      originalText: 'Which database?',
      floor: null,
      blocked: false,
      informational: false,
      holdKey: 'ask:local:ask_1',
      directNotice: { channel: 'native', request: null }
    })
    const [held] = hold.items(['held'])
    return { hold, itemId: held?.id ?? '' }
  }

  function settlementOver(hold: AvatarHold, run: AvatarItemActionRunner): AvatarSettlement {
    return new AvatarSettlement({
      stores,
      rpc: { call: run, isPairedHost: () => true, pairedHostIds: () => [REMOTE_HOST] },
      hold
    })
  }

  it('tells listeners an item its source ended under a failed answer was not answered', async () => {
    const { hold, itemId } = heldAsk()
    const persistence = createInboxStoreHoldPersistence(stores.inbox)
    const ledger = new NeedsYouLedger({ hold, persistence, hostId: AVATAR_LOCAL_HOST_ID })
    const heard: (string | undefined)[] = []
    ledger.onChange((item) => heard.push(item.resolution?.by))
    setNeedsYouLedger(ledger)
    try {
      await expect(
        settlementOver(hold, runner.run).answer(
          { itemId, optionId: 'keep' },
          async (hostId, method, params) => {
            if (method === 'ask.answer') {
              hold.resolveHoldKey('ask:local:ask_1')
              throw new Error('ask service down')
            }
            return runner.run(hostId, method, params)
          }
        )
      ).rejects.toThrow('ask service down')
      expect(heard.at(-1)).toBe('source')
    } finally {
      setNeedsYouLedger(null)
    }
  })

  for (const delivery of DELIVERIES) {
    it(`releases a failed settlement's claim after the ${delivery.name} delivered the item`, async () => {
      const { hold, itemId } = heldAsk()
      const failing = settlementOver(hold, async (hostId, method, params) => {
        if (method !== 'ask.answer') {
          return runner.run(hostId, method, params)
        }
        delivery.deliver(hold)
        throw new Error('ask service down')
      })

      await expect(
        failing.run(
          'avatar_settle',
          { itemId, ruleId: confirmedRule(), answer: { optionId: 'keep' } },
          { sessionId: 's', turn: null }
        )
      ).rejects.toThrow('ask service down')

      expect(stores.inbox.get(itemId)).toMatchObject({
        state: 'delivered-direct',
        resolution: null
      })
      const retried = await settlementOver(hold, runner.run).answer(
        { itemId, optionId: 'drop' },
        runner.run
      )
      expect(retried.item.state).toBe('resolved')
    })

    it(`releases a failed answer's claim after the ${delivery.name} delivered the item`, async () => {
      const { hold, itemId } = heldAsk()
      const answering = settlementOver(hold, runner.run)

      await expect(
        answering.answer({ itemId, optionId: 'keep' }, async (hostId, method, params) => {
          if (method !== 'ask.answer') {
            return runner.run(hostId, method, params)
          }
          delivery.deliver(hold)
          throw new Error('ask service down')
        })
      ).rejects.toThrow('ask service down')

      expect(stores.inbox.get(itemId)).toMatchObject({
        state: 'delivered-direct',
        resolution: null
      })
      const retried = await answering.answer({ itemId, optionId: 'drop' }, runner.run)
      expect(retried.item.state).toBe('resolved')
    })

    it(`settles a claimed item the ${delivery.name} delivered while the action succeeded`, async () => {
      const { hold, itemId } = heldAsk()
      const settling = settlementOver(hold, async (hostId, method, params) => {
        if (method === 'ask.answer') {
          delivery.deliver(hold)
        }
        return runner.run(hostId, method, params)
      })

      await settling.run(
        'avatar_settle',
        { itemId, ruleId: confirmedRule(), answer: { optionId: 'keep' } },
        { sessionId: 's', turn: null }
      )

      expect(stores.inbox.get(itemId)).toMatchObject({
        state: 'settled',
        resolution: { by: 'rule' }
      })
    })
  }
})

describe('avatar.answer', () => {
  const ANSWER_CASES: {
    item: Pick<InboxItem, 'kind' | 'holdKey'>
    answer: object
    method: string
    params: object
  }[] = [
    {
      item: { kind: 'heimdall-approval', holdKey: 'heimdall:w_1:esc_1' },
      answer: { optionId: 'yes' },
      method: 'heimdall:command',
      params: {
        command: {
          kind: 'approve',
          scope: { actionKind: 'merge', contentIdentity: 'sha', evidenceKey: 'ev' }
        }
      }
    },
    {
      item: { kind: 'loop-cap', holdKey: 'loop:loop_1:cap-reached' },
      answer: { optionId: 'stop' },
      method: 'loops:stop',
      params: { loopId: 'loop_1', mode: 'after-iteration' }
    }
  ]

  for (const { item, answer, method, params } of ANSWER_CASES) {
    it(`runs your ${item.kind} answer as ${method} and resolves the item`, async () => {
      const saved = save(item)
      const result = await settlement.answer({ itemId: saved.id, ...answer }, runner.run)
      expect(runner.actions()).toEqual([method])
      expect(runner.calls.find((call) => call.method === method)?.params).toMatchObject(params)
      expect(result.item.state).toBe('resolved')
      expect(releases).toEqual([{ itemIds: [saved.id], outcome: 'resolved-elsewhere' }])
    })
  }

  it('accepts a direct item', async () => {
    const saved = save({ kind: 'loop-paused', holdKey: 'loop:loop_1:paused', state: 'direct' })
    const result = await settlement.answer({ itemId: saved.id, optionId: 'resume' }, runner.run)
    expect(result.item.state).toBe('resolved')
    expect(runner.actions()).toEqual(['loops:resume'])
  })

  it('answers remote approvals on their source host and forwards nothing', async () => {
    for (const { item, answer } of ANSWER_CASES.slice(0, 1)) {
      const saved = save({ ...item, hostId: REMOTE_HOST })
      const error = await settlement
        .answer({ itemId: saved.id, ...answer }, runner.run)
        .catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(AvatarSettlementError)
      expect(error instanceof AvatarSettlementError ? [error.code, error.data] : null).toEqual([
        'item_answer_on_source',
        { hostId: REMOTE_HOST }
      ])
      expect(stores.inbox.get(saved.id)?.state).toBe('held')
    }
    expect(runner.calls).toEqual([])
  })

  it('forwards a remote ask answer to its host', async () => {
    const saved = save({
      kind: 'ask',
      holdKey: `ask:${REMOTE_HOST}:ask_1`,
      hostId: REMOTE_HOST,
      state: 'direct'
    })
    await settlement.answer({ itemId: saved.id, optionId: 'drop' }, runner.run)
    expect(runner.calls.map((call) => [call.hostId, call.method])).toEqual([
      [REMOTE_HOST, 'ask.snapshot'],
      [REMOTE_HOST, 'ask.answer']
    ])
  })
})

describe('avatar.ruleConfirm (SC-8)', () => {
  it.each([
    'Start the digest service the normal way, never with HOME= set in front of the command. Tell any agent that will start or restart it. Proposed after reading the pending questions.',
    "When the agent and I (the avatar) agree on a small detail, go with it and tell the user afterwards. Only ask the user when it changes what they get, costs money or can't be undone."
  ])('returns Mac and phone confirmation routes for %s without confirming it', async (text) => {
    const result = await settlement.run(
      'avatar_rule_add',
      {
        text,
        kind: 'judgment',
        scope: { kind: 'global', id: null },
        coversKinds: ['ask']
      },
      { sessionId: 's', turn: null }
    )
    expect(result).toMatchObject({
      rule: { text, state: 'proposed', confirmedAt: null },
      confirmation: expect.stringContaining('Quirky on the Mac shows a "Make it a rule" button')
    })
    expect(result).toMatchObject({
      confirmation: expect.stringContaining(
        'Before saying a rule is still proposed, read `avatar.rules`'
      )
    })
    expect(result).toMatchObject({
      confirmation: expect.stringContaining(
        'on the phone, use "Confirm" in the avatar\'s Rules screen'
      )
    })
    expect(result).not.toMatchObject({
      confirmation: expect.stringContaining('Do not send them to the Rules page')
    })
    expect(stores.rules.listLive().at(-1)?.confirmedAt).toBeNull()
  })

  async function proposeFrom(item: InboxItem): Promise<AvatarRule> {
    await settlement.run(
      'avatar_rule_add',
      {
        text: 'restart a paused loop once',
        kind: 'judgment',
        scope: { kind: 'global', id: null },
        itemId: item.id
      },
      { sessionId: 's', turn: null }
    )
    const rule = stores.rules.listLive().at(-1)
    if (rule === undefined) {
      throw new Error('the avatar proposed no rule')
    }
    expect(rule.state).toBe('proposed')
    return rule
  }

  it('confirms a rule proposed from an item, narrowing its scope, so a settle refused before is allowed after', async () => {
    const saved = save({
      kind: 'loop-paused',
      holdKey: 'loop:loop_1:paused',
      source: { kind: 'loop', id: 'loop_1', repoId: 'repo-billing' }
    })
    const proposed = await proposeFrom(saved)
    expect(proposed.coversKinds).toEqual(['loop-paused'])
    const ruleId = proposed.id
    const settle = () =>
      settlement.run(
        'avatar_settle',
        { itemId: saved.id, ruleId, answer: { optionId: 'resume' } },
        { sessionId: 's', turn: null }
      )

    const before = await settle().catch((caught: unknown) => caught)
    expect(before instanceof AvatarGateError ? before.code : before).toBe('avatar_cannot_settle')
    expect(runner.actions()).toEqual([])

    const { rule } = await settlement.confirmRule({
      ruleId,
      scope: { kind: 'repo', id: 'repo-billing' }
    })
    expect(rule).toMatchObject({
      state: 'active',
      confirmedAt: expect.any(Number),
      scope: { kind: 'repo', id: 'repo-billing' }
    })

    await expect(settle()).resolves.toMatchObject({ item: { state: 'settled' } })
    expect(runner.actions()).toEqual(['loops:resume'])
  })

  it('refuses a confirm that widens the scope and leaves the rule proposed', async () => {
    const rule = stores.rules.add(
      {
        text: 'restart billing loops',
        kind: 'judgment',
        action: null,
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      'avatar'
    )

    await expect(
      settlement.confirmRule({ ruleId: rule.id, scope: { kind: 'global', id: null } })
    ).rejects.toThrow(expect.objectContaining({ code: 'rule_scope' }))
    expect(stores.rules.get(rule.id)?.state).toBe('proposed')
  })

  it('lets a confirm narrow the kinds a rule covers but never widen them', async () => {
    const saved = save({ kind: 'loop-paused', holdKey: 'loop:loop_1:paused' })
    const { id: ruleId } = await proposeFrom(saved)

    await expect(
      settlement.confirmRule({ ruleId, coversKinds: ['loop-paused', 'ask'] })
    ).rejects.toThrow(expect.objectContaining({ code: 'rule_scope' }))
    expect(stores.rules.get(ruleId)?.state).toBe('proposed')

    const { rule } = await settlement.confirmRule({ ruleId, coversKinds: [] })
    expect(rule).toMatchObject({ state: 'active', coversKinds: [] })
    expect(await settleError(saved.id, ruleId, {})).toMatchObject({
      detail: { reason: 'rule-does-not-cover' }
    })
  })
})

describe('avatar.reopen', () => {
  it('opens a reopened item with the original words and undoes nothing', async () => {
    const ruleId = confirmedRule()
    const saved = save({
      kind: 'loop-paused',
      holdKey: 'loop:loop_1:paused',
      originalText: 'loop paused: flaky test'
    })
    await settlement.run(
      'avatar_settle',
      { itemId: saved.id, ruleId, answer: {} },
      { sessionId: 's', turn: null }
    )
    const callsBefore = runner.calls.length

    const { item } = settlement.reopen({ itemId: saved.id })

    expect(item).toMatchObject({
      kind: 'reopened',
      originalText: 'loop paused: flaky test',
      state: 'direct'
    })
    expect(runner.calls).toHaveLength(callsBefore)
    expect(stores.inbox.get(saved.id)?.state).toBe('settled')
    expect(stores.rules.get(ruleId)?.state).toBe('active')
  })
})

describe('avatar_pass sends before marking', () => {
  it.each([
    ['nothing can show it yet', async () => false],
    [
      'the notification fails',
      async (): Promise<boolean> => {
        throw new Error('delivery service down')
      }
    ]
  ])('leaves items and receipts unmarked when %s', async (_label, notify) => {
    const items = [
      save({ kind: 'ask', holdKey: 'ask:local:ask_1' }),
      save({ kind: 'loop-paused', holdKey: 'loop:loop_1:paused' })
    ]
    const holdRelease = vi.fn(async () => ({ items: [] }))
    const pass = new AvatarPass({
      stores,
      hold: { release: holdRelease },
      notify,
      dismiss: () => {},
      warn: () => {}
    })
    const passing = new AvatarSettlement({
      stores,
      rpc: { call: runner.run, isPairedHost: () => false, pairedHostIds: () => [] },
      hold: { release: async () => ({ items: [] }) },
      pass: (args) => pass.pass(args)
    })

    const result = await passing.run(
      'avatar_pass',
      { itemIds: items.map((item) => item.id) },
      { sessionId: 's', turn: null }
    )

    const { batchId } = z.object({ batchId: z.string() }).parse(result)
    expect(stores.deliveries.getBatch(batchId)).toMatchObject({ state: 'sending', sentAt: null })
    for (const item of items) {
      expect(stores.deliveries.receipt(item.id)).toBeNull()
      expect(stores.inbox.get(item.id)).toMatchObject({ state: 'batched', batchId })
    }
    expect(holdRelease).not.toHaveBeenCalled()
  })
})

describe('rules that lift the floor', () => {
  it('records an approval rule with its pattern, and states its limits in the rule text', async () => {
    const added = await settlement.run(
      'avatar_rule_add',
      {
        text: 'approve pnpm test in billing-api',
        kind: 'action',
        action: {
          verb: 'approval.respond',
          effect: 'allowFloor',
          pattern: { kind: 'command', value: 'pnpm test' }
        },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      { sessionId: 's', turn: null }
    )
    const { rule } = z.object({ rule: z.custom<AvatarRule>() }).parse(added)

    expect(rule.state).toBe('proposed')
    expect(rule.action?.pattern).toEqual({ kind: 'command', value: 'pnpm test' })
    expect(rule.text).toContain('Only for command `pnpm test`.')
  })

  it('says what prompted a proposal when the turn read an agent, naming the newest read', async () => {
    const added = await settlement.run(
      'avatar_rule_add',
      {
        text: 'approve pnpm test in billing-api',
        kind: 'action',
        action: {
          verb: 'approval.respond',
          effect: 'allowFloor',
          pattern: { kind: 'command', value: 'pnpm test' }
        },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      { sessionId: 's', turn: null, agentReads: ['chat chat-1', 'terminal term-9'] }
    )
    const { rule } = z.object({ rule: z.custom<AvatarRule>() }).parse(added)

    expect(rule.text).toBe(
      'approve pnpm test in billing-api Only for command `pnpm test`. Proposed after reading terminal term-9.'
    )
  })

  it.each(['orchestration-gate', 'agent-tool-request'])(
    'proposes a judgment rule covering the question-only kind %s',
    async (kind) => {
      const added = await settlement.run(
        'avatar_rule_add',
        {
          text: 'answer these for me',
          kind: 'judgment',
          scope: { kind: 'global', id: null },
          coversKinds: [kind]
        },
        { sessionId: 's', turn: null }
      )
      const { rule } = z.object({ rule: z.custom<AvatarRule>() }).parse(added)
      expect(rule.coversKinds).toEqual([kind])
    }
  )

  it('adds no provenance to a rule proposed in a turn that read no agent', async () => {
    const added = await settlement.run(
      'avatar_rule_add',
      {
        text: 'restart paused loops',
        kind: 'judgment',
        scope: { kind: 'global', id: null },
        coversKinds: ['loop-paused']
      },
      { sessionId: 's', turn: null, agentReads: [] }
    )
    const { rule } = z.object({ rule: z.custom<AvatarRule>() }).parse(added)
    expect(rule.text).toBe('restart paused loops')
  })

  it('says a worktree removal rule never removes unmerged work (SC-13)', async () => {
    const added = await settlement.run(
      'avatar_rule_add',
      {
        text: 'remove worktrees in scratch-repo',
        kind: 'action',
        action: { verb: 'worktree.rm', effect: 'allowFloor', condition: 'merged' },
        scope: { kind: 'repo', id: 'scratch' }
      },
      { sessionId: 's', turn: null }
    )
    const { rule } = z.object({ rule: z.custom<AvatarRule>() }).parse(added)
    expect(rule.text).toContain('Only when merged. Never removes unmerged work.')
    expect(rule.action?.condition).toBe('merged')
  })

  it('refuses a confirm that widens the pattern, and keeps the rule proposed', async () => {
    const proposed = stores.rules.add(
      {
        text: 'approve pnpm test in billing-api',
        kind: 'action',
        action: {
          verb: 'approval.respond',
          effect: 'allowFloor',
          pattern: { kind: 'command', value: 'pnpm test' }
        },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      'avatar'
    )
    for (const pattern of [
      { kind: 'command', value: 'pnpm' },
      { kind: 'command', value: 'npm test' },
      { kind: 'tool', value: 'Bash' }
    ] as const) {
      await expect(settlement.confirmRule({ ruleId: proposed.id, pattern })).rejects.toThrow(
        expect.objectContaining({ code: 'rule_scope' })
      )
    }
    expect(stores.rules.get(proposed.id)?.state).toBe('proposed')

    const { rule } = await settlement.confirmRule({
      ruleId: proposed.id,
      pattern: { kind: 'command', value: 'pnpm test --run' }
    })
    expect(rule).toMatchObject({
      state: 'active',
      action: { pattern: { kind: 'command', value: 'pnpm test --run' } }
    })
  })

  it('stores the digest of the script a confirmed command pattern runs', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'avatar-confirm-'))
    writeFileSync(path.join(directory, 'package.json'), '{"scripts":{"test":"vitest run"}}')
    const withRepo = new AvatarSettlement({
      stores,
      rpc: { call: runner.run, isPairedHost: () => true, pairedHostIds: () => [] },
      hold: { release: vi.fn(async () => ({ items: [] })) },
      repoPath: (repoId) => (repoId === 'repo-billing' ? directory : null)
    })
    const proposed = stores.rules.add(
      {
        text: 'approve pnpm test',
        kind: 'action',
        action: {
          verb: 'approval.respond',
          effect: 'allowFloor',
          pattern: { kind: 'command', value: 'pnpm test' }
        },
        scope: { kind: 'repo', id: 'repo-billing' }
      },
      'avatar'
    )
    const { rule } = await withRepo.confirmRule({ ruleId: proposed.id })
    rmSync(directory, { recursive: true, force: true })

    expect(rule.action?.pattern).toMatchObject({
      scriptDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      scriptSource: 'test: vitest run'
    })
  })
})
