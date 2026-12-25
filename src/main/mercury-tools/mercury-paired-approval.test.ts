// A Mercury proposal approved from your paired phone over the path the phone uses: the floor's real
// hold on the real ask registry, answered through the production dispatcher with what the phone's
// transport stamps. Paired clients drive the desktop-hosted supervisor; no owner runs elsewhere.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_VERIFIED_HOLD_CAPABILITY } from '../../shared/avatar/avatar-capability'
import { AVATAR_FLOOR_HOLD_TIMEOUT_MS } from '../../shared/avatar/avatar-types'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { closeFloorCard, holdForYou, storedFloorAnswer } from '../avatar/avatar-floor-hold'
import {
  bindDurableDispatchOrigins,
  type DurableDispatchOrigins
} from '../mercury/__fixtures__/durable-dispatch-origins'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { mercuryProfileKey } from '../mercury/mercury-profile-store'
import type * as MercuryProfilesHost from '../mercury/mercury-profiles-host'
import type { RpcRequest } from '../runtime/rpc/core'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import {
  rpcContextFromTransport,
  type RpcDispatchStreamingOptions
} from '../runtime/rpc/dispatcher-stream-options'
import { ASK_METHODS } from '../runtime/rpc/methods/fork-ask-question-tool/ask'
import {
  createAskRpcHarness,
  type AskRpcHarness
} from '../runtime/rpc/methods/fork-ask-question-tool/ask-rpc-test-harness'
import { markMercuryOwnerSend } from '../runtime/rpc/methods/mercury-owner-send-origin'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/rpc-caller-identity'
import { mercuryBotRevision, mercuryBotUpdate, type MercuryBotPort } from './mercury-bot-resource'
import { MercuryPlanService } from './mercury-plan-service'
import { MercuryProposalService, type MercuryProposalHold } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import type { MercuryToolCaller } from './mercury-tool-contract'
import {
  bindMercuryBotTools,
  bindMercuryProposalHolds,
  mercuryProposalServices,
  mercuryProposalStore,
  resumeUnsettledMercuryChanges,
  shutdownMercuryTools
} from './mercury-tool-host'

// only the ask methods are registered, so the dispatcher's module graph stays small
vi.mock('../runtime/rpc/methods/index', () => ({ ALL_RPC_METHODS: [] }))
// owner marks are made only on a host that runs Mercury profiles; these tests are that host
vi.mock('../mercury/mercury-profiles-host', async (importOriginal) => ({
  ...(await importOriginal<typeof MercuryProfilesHost>()),
  getMercuryProfiles: () => ({
    quirkyProfileId: 'qp',
    service: {
      engine: () => 'mercury',
      ref: (slot: MercuryProfileSlot) => ({ ...slot, executionHostId: 'local' })
    }
  })
}))

const AVATAR: MercuryToolCaller = {
  role: 'avatar',
  slot: { quirkyProfileId: 'qp', role: 'avatar' },
  profileKey: mercuryProfileKey({
    executionHostId: 'local',
    quirkyProfileId: 'qp',
    role: 'avatar'
  }),
  sessionId: 'avatar-chat',
  mercurySessionId: 'owner-session',
  turnId: 'turn-1',
  origin: 'interactive',
  scope: 'propose'
}

const PHONE: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'phone-1',
  clientKind: 'mobile',
  callerScope: { kind: 'mobile' },
  clientCapabilities: [AVATAR_VERIFIED_HOLD_CAPABILITY]
}
const OLD_PHONE: RpcDispatchStreamingOptions = { ...PHONE, clientCapabilities: [] }
const PAIRED_DESKTOP: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'desktop-2',
  clientKind: 'runtime',
  callerScope: { kind: 'runtime-paired', grants: [] },
  clientCapabilities: [AVATAR_VERIFIED_HOLD_CAPABILITY]
}
const DESKTOP_UI: RpcDispatchStreamingOptions = { caller: DESKTOP_RPC_CALLER }
const LOCAL_CLI: RpcDispatchStreamingOptions = {}
const CHANGE_KINDS = ['proposal', 'plan'] as const
type ChangeKind = (typeof CHANGE_KINDS)[number]
const YES = { allow: { value: true, source: 'input' } }

function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

describe('a Mercury proposal answered from a paired client', () => {
  const asks = createAskRpcHarness()
  let h: AskRpcHarness
  let dir = ''
  let store: MercuryProposalStore
  let current: BotDefinition
  let writes: string[]
  let origins: DurableDispatchOrigins

  const port: MercuryBotPort = {
    get: (botId) => (botId === current.id ? current : null),
    update: async (botId, patch, _record, guard) => {
      guard(current)
      current = { ...current, ...patch, updatedAt: current.updatedAt + 1 }
      writes.push(botId)
      return current
    },
    offerInstructions: async () => false
  }

  beforeEach(() => {
    origins = bindDurableDispatchOrigins()
    h = asks.setup()
    dir = mkdtempSync(join(tmpdir(), 'mercury-paired-approval-'))
    store = new MercuryProposalStore(join(dir, 'proposals.db'))
    writes = []
    current = {
      id: 'b1',
      name: 'Scout',
      instructions: 'Watch the queue.',
      channels: ['home'],
      schedule: null,
      template: null,
      model: null,
      paused: false,
      createdAt: 1,
      updatedAt: 1,
      deletedAt: null
    }
  })

  afterEach(async () => {
    vi.useRealTimers()
    await shutdownMercuryTools()
    origins.close()
    store.close()
    asks.cleanup()
    rmSync(dir, { recursive: true, force: true })
  })

  function holdOn(host: AskRpcHarness): MercuryProposalHold {
    return (input, signal) => holdForYou(host.registry, input, signal)
  }

  /** The proposal service on one run of the host, holding on that run's ask registry. */
  function serviceOn(
    host: AskRpcHarness,
    hold: MercuryProposalHold = holdOn(host)
  ): MercuryProposalService {
    return new MercuryProposalService({
      store,
      operations: [mercuryBotUpdate(port)],
      hold,
      storedAnswer: (requestKey) => storedFloorAnswer(host.registry, requestKey),
      closeCard: (requestKey) => closeFloorCard(host.registry, requestKey),
      actorPermitted: () => true
    })
  }

  /** One run of the desktop: the production tool host, holding on that run's ask registry. */
  function startRun(host: AskRpcHarness): void {
    bindMercuryBotTools(
      { invoke: async () => ({ result: null }) },
      { ...port, name: () => current.name }
    )
    bindMercuryProposalHolds(
      holdOn(host),
      (requestKey) => storedFloorAnswer(host.registry, requestKey),
      (requestKey) => closeFloorCard(host.registry, requestKey)
    )
  }

  async function openChange(kind: ChangeKind): Promise<{ id: string; askId: string }> {
    const services = await mercuryProposalServices(dir)
    if (services === null) {
      throw new Error('The tool host is not bound.')
    }
    const args = { botId: 'b1', baseRevision: mercuryBotRevision(current), name: 'Renamed' }
    const id =
      kind === 'proposal'
        ? (await services.proposals.propose(AVATAR, 'bot_update', args)).proposalId
        : (await proposePlan(services.plans)).planId
    return { id, askId: await heldCard(h, id) }
  }

  function changeStatus(kind: ChangeKind, id: string): string | undefined {
    const changes = mercuryProposalStore(dir)
    return (kind === 'proposal' ? changes.get(id) : changes.plan(id))?.status
  }

  function proposePlan(plans: MercuryPlanService) {
    return plans.propose(AVATAR, {
      title: 'Rename the bot',
      items: [
        {
          key: 'rename',
          operation: 'bot_update',
          args: { botId: 'b1', baseRevision: mercuryBotRevision(current), name: 'Planned' }
        }
      ]
    })
  }

  function answer(host: AskRpcHarness, askId: string, transport: RpcDispatchStreamingOptions) {
    const request: RpcRequest = {
      id: 'rpc_1',
      authToken: 'token',
      method: 'ask.answer',
      params: { askId, answers: YES, skipped: [] }
    }
    return new RpcDispatcher({ runtime: host.runtime, methods: ASK_METHODS }).dispatch(
      request,
      transport
    )
  }

  /** The card a proposal's or plan's hold opened, once the hold has registered it. */
  async function heldCard(host: AskRpcHarness, changeId: string): Promise<string> {
    let askId: string | undefined
    await vi.waitFor(() => {
      askId = host.askDb
        .listPending()
        .find((row) => row.request_id.endsWith(`mercury-${changeId}`))?.ask_id
      expect(askId).toBeDefined()
    })
    return askId ?? ''
  }

  function propose(service: MercuryProposalService) {
    return service.propose(AVATAR, 'bot_update', {
      botId: 'b1',
      baseRevision: mercuryBotRevision(current),
      name: 'Renamed'
    })
  }

  it('applies once on your phone, refuses every other caller, and ignores a resend after reconnecting', async () => {
    const service = serviceOn(h)
    const proposal = await propose(service)
    const askId = await heldCard(h, proposal.proposalId)

    for (const [name, transport] of [
      ['a local script', LOCAL_CLI],
      ['a paired desktop client', PAIRED_DESKTOP],
      ['a phone that cannot show a verified hold', OLD_PHONE]
    ] as const) {
      expect(await answer(h, askId, transport), name).toMatchObject({ ok: false })
    }
    expect(h.askDb.listPending().map((row) => row.ask_id)).toContain(askId)
    expect(store.get(proposal.proposalId)?.status).toBe('pending')

    expect(await answer(h, askId, PHONE)).toMatchObject({ ok: true, result: { committed: true } })
    await vi.waitFor(() => expect(store.get(proposal.proposalId)?.status).toBe('applied'))
    expect(current.name).toBe('Renamed')

    // the phone lost the reply and sends the same answer again once it reconnects
    expect(await answer(h, askId, PHONE)).toMatchObject({ ok: true, result: { committed: false } })
    expect(await answer(h, askId, DESKTOP_UI)).toMatchObject({
      ok: true,
      result: { committed: false }
    })
    expect(writes).toEqual(['b1'])
    service.close()
  })

  it('applies exactly one change when the desktop and the phone approve at once', async () => {
    const service = serviceOn(h)
    const proposal = await propose(service)
    const askId = await heldCard(h, proposal.proposalId)

    const replies = await Promise.all([answer(h, askId, PHONE), answer(h, askId, DESKTOP_UI)])

    expect(replies.map((reply) => field(field(reply, 'result'), 'committed')).sort()).toEqual([
      false,
      true
    ])
    await vi.waitFor(() => expect(store.get(proposal.proposalId)?.status).toBe('applied'))
    expect(writes).toEqual(['b1'])
    service.close()
  })

  it.each(CHANGE_KINDS)(
    'keeps the card of a %s open across a restart, and applies it once with no chat running',
    async (kind) => {
      startRun(h)
      const { id, askId } = await openChange(kind)
      await shutdownMercuryTools()

      const restarted = h.simulateRestart()
      startRun(restarted)
      await resumeUnsettledMercuryChanges(dir)
      expect(restarted.registry.listOpen().map((ask) => ask.askId)).toEqual([askId])
      expect(changeStatus(kind, id)).toBe('pending')

      expect(await answer(restarted, askId, PHONE)).toMatchObject({
        ok: true,
        result: { committed: true }
      })
      await vi.waitFor(() => expect(changeStatus(kind, id)).toBe('applied'))
      expect(await answer(restarted, askId, PHONE)).toMatchObject({
        ok: true,
        result: { committed: false }
      })
      expect(writes).toEqual(['b1'])
    }
  )

  it.each(
    CHANGE_KINDS.flatMap((kind) => [
      { kind, given: 'in time', answeredAfterMs: 60_000, status: 'applied', written: ['b1'] },
      {
        kind,
        given: 'too late',
        answeredAfterMs: AVATAR_FLOOR_HOLD_TIMEOUT_MS,
        status: 'expired',
        written: []
      }
    ])
  )(
    'settles a $kind as $status when its Yes was given $given and is only read after it expired',
    async ({ kind, answeredAfterMs, status, written }) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      startRun(h)
      const { id, askId } = await openChange(kind)
      const proposedAt = Date.now()
      await shutdownMercuryTools()

      const restarted = h.simulateRestart()
      startRun(restarted)
      vi.setSystemTime(proposedAt + answeredAfterMs)
      expect(await answer(restarted, askId, PHONE)).toMatchObject({
        ok: true,
        result: { committed: true }
      })
      vi.setSystemTime(proposedAt + 2 * AVATAR_FLOOR_HOLD_TIMEOUT_MS)
      await mercuryProposalServices(dir)

      await vi.waitFor(() => expect(changeStatus(kind, id)).toBe(status))
      expect(writes).toEqual(written)
    }
  )

  it('keeps a plan waiting across a restart, so your answer afterwards still applies it', async () => {
    const before = new MercuryPlanService({ store, proposals: serviceOn(h), hold: holdOn(h) })
    const { planId } = await proposePlan(before)
    const askId = await heldCard(h, planId)
    before.close()
    // whatever the quit set off lands before the next run starts
    await new Promise((resolve) => setImmediate(resolve))
    expect(h.askDb.getAsk(askId)?.status).toBe('registered')

    const restarted = h.simulateRestart()
    const after = new MercuryPlanService({
      store,
      proposals: serviceOn(restarted),
      hold: holdOn(restarted)
    })
    await after.resume()
    expect(await heldCard(restarted, planId)).toBe(askId)
    expect(store.plan(planId)?.status).toBe('pending')

    expect(await answer(restarted, askId, PHONE)).toMatchObject({
      ok: true,
      result: { committed: true }
    })
    await vi.waitFor(() => expect(store.plan(planId)?.status).toBe('applied'))
    expect(writes).toEqual(['b1'])
    after.close()
  })

  it('records an unanswered card as timed out, not as your rejection', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const service = serviceOn(h)
    const proposal = await propose(service)
    const askId = await heldCard(h, proposal.proposalId)

    await vi.advanceTimersByTimeAsync(AVATAR_FLOOR_HOLD_TIMEOUT_MS)

    expect(h.askDb.getAsk(askId)?.status).toBe('timed_out')
    expect(store.get(proposal.proposalId)?.status).toBe('expired')
    service.close()
  })

  it.each(CHANGE_KINDS)(
    'records an unanswered %s as expired when the clock was set back while its card was open',
    async (kind) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      startRun(h)
      const { id } = await openChange(kind)

      vi.setSystemTime(Date.now() - 5_000)
      await vi.advanceTimersByTimeAsync(AVATAR_FLOOR_HOLD_TIMEOUT_MS + 1_000)

      expect(h.registry.listOpen()).toEqual([])
      expect(changeStatus(kind, id)).toBe('expired')
      expect(writes).toEqual([])
    }
  )

  it.each(CHANGE_KINDS)(
    'applies a Yes given on a %s after its quit once, however often Quirky then restarts',
    async (kind) => {
      startRun(h)
      const { id, askId } = await openChange(kind)
      await shutdownMercuryTools()
      expect(await answer(h, askId, PHONE)).toMatchObject({
        ok: true,
        result: { committed: true }
      })
      expect(writes).toEqual([])

      let run = h
      for (let restarts = 0; restarts < 2; restarts += 1) {
        run = run.simulateRestart()
        startRun(run)
        await resumeUnsettledMercuryChanges(dir)
        await mercuryProposalServices(dir)
        await vi.waitFor(() => expect(changeStatus(kind, id)).toBe('applied'))
        await shutdownMercuryTools()
      }
      expect(writes).toEqual(['b1'])
    }
  )

  it.each([
    { card: 'with its deadline', storesDeadline: true, beforeResume: 'timed_out' },
    {
      card: 'by a build that stored no deadline',
      storesDeadline: false,
      beforeResume: 'registered'
    }
  ])(
    'closes the cards of a proposal and a plan that expired while Quirky was closed, stored $card',
    async ({ storesDeadline, beforeResume }) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const hold: MercuryProposalHold = ({ timeoutMs, ...input }, signal) =>
        holdOn(h)(storesDeadline ? { ...input, timeoutMs } : input, signal)
      const before = serviceOn(h, hold)
      const proposal = await propose(before)
      const plansBefore = new MercuryPlanService({ store, proposals: before, hold })
      const plan = await proposePlan(plansBefore)
      const askIds = [await heldCard(h, proposal.proposalId), await heldCard(h, plan.planId)]
      plansBefore.close()
      before.close()

      vi.setSystemTime(Date.now() + AVATAR_FLOOR_HOLD_TIMEOUT_MS)
      const restarted = h.simulateRestart()
      await vi.advanceTimersByTimeAsync(1)
      const cards = () => askIds.map((askId) => h.askDb.getAsk(askId)?.status)
      expect(cards()).toEqual([beforeResume, beforeResume])

      const after = serviceOn(restarted)
      after.resume()
      await new MercuryPlanService({ store, proposals: after, hold: holdOn(restarted) }).resume()

      const closed = storesDeadline ? 'timed_out' : 'unavailable'
      expect(cards()).toEqual([closed, closed])
      expect(store.get(proposal.proposalId)?.status).toBe('expired')
      expect(store.plan(plan.planId)?.status).toBe('expired')
      for (const askId of askIds) {
        expect(await answer(restarted, askId, PHONE)).toMatchObject({
          ok: true,
          result: { committed: false }
        })
      }
      expect(writes).toEqual([])
    }
  )

  it('marks a send yours only from your desktop or your paired phone', () => {
    const request: RpcRequest = { id: 'rpc_2', authToken: 'token', method: 'agentSession.send' }
    const cases: [string, RpcDispatchStreamingOptions, 'owner' | null][] = [
      ['your paired phone', PHONE, 'owner'],
      ['the desktop window', DESKTOP_UI, 'owner'],
      ['a paired desktop client', PAIRED_DESKTOP, null],
      ['a local script', LOCAL_CLI, null],
      ['a mobile-scoped call with no device', { clientKind: 'mobile' }, null]
    ]
    for (const [name, transport, expected] of cases) {
      const id = `send-${name}`
      markMercuryOwnerSend(rpcContextFromTransport(h.runtime, request, transport, undefined), {
        sessionId: 'chat',
        messageId: id,
        body: { blocks: [{ type: 'text', text: 'Rename it' }] }
      })
      expect(origins.claim('chat', id, 'Rename it')?.kind ?? null, name).toBe(expected)
      expect(origins.claim('chat', id, 'Rename it'), `${name}, taken twice`).toBeNull()
    }
  })
})
