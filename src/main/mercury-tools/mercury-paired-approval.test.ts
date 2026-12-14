// A Mercury proposal approved from your paired phone over the path the phone uses: the floor's real
// hold on the real ask registry, answered through the production dispatcher with what the phone's
// transport stamps. Paired clients drive the desktop-hosted supervisor; no owner runs elsewhere.

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_VERIFIED_HOLD_CAPABILITY } from '../../shared/avatar/avatar-capability'
import type { BotDefinition } from '../../shared/bots/bot-types'
import { holdForYou } from '../avatar/avatar-floor-hold'
import {
  bindDurableDispatchOrigins,
  type DurableDispatchOrigins
} from '../mercury/__fixtures__/durable-dispatch-origins'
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
import { MercuryProposalService } from './mercury-proposal-service'
import { MercuryProposalStore } from './mercury-proposal-store'
import type { MercuryToolCaller } from './mercury-tool-contract'

// only the ask methods are registered, so the dispatcher's module graph stays small
vi.mock('../runtime/rpc/methods/index', () => ({ ALL_RPC_METHODS: [] }))
// owner marks are made only on a host that runs Mercury profiles; these tests are that host
vi.mock('../mercury/mercury-profiles-host', async (importOriginal) => ({
  ...(await importOriginal<typeof MercuryProfilesHost>()),
  getMercuryProfiles: () => ({ quirkyProfileId: 'qp' })
}))

const AVATAR: MercuryToolCaller = {
  role: 'avatar',
  slot: { quirkyProfileId: 'qp', role: 'avatar' },
  profileKey: 'avatar-profile',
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

  afterEach(() => {
    origins.close()
    store.close()
    asks.cleanup()
    rmSync(dir, { recursive: true, force: true })
  })

  /** The proposal service on one run of the host, holding on that run's ask registry. */
  function serviceOn(host: AskRpcHarness): MercuryProposalService {
    return new MercuryProposalService({
      store,
      operations: [mercuryBotUpdate(port)],
      hold: (input, signal) => holdForYou(host.registry, input, signal),
      actorPermitted: () => true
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

  /** The card a proposal's hold opened, once the hold has registered it. */
  async function heldCard(host: AskRpcHarness, proposalId: string): Promise<string> {
    let askId: string | undefined
    await vi.waitFor(() => {
      askId = host.askDb
        .listPending()
        .find((row) => row.request_id.endsWith(`mercury-${proposalId}`))?.ask_id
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

  it('keeps the same card open across a restart, so the phone approves it once after reconnecting', async () => {
    const before = serviceOn(h)
    const proposal = await propose(before)
    const askId = await heldCard(h, proposal.proposalId)
    before.close()

    const restarted = h.simulateRestart()
    const after = serviceOn(restarted)
    after.resume()
    expect(await heldCard(restarted, proposal.proposalId)).toBe(askId)
    expect(store.get(proposal.proposalId)?.status).toBe('pending')

    expect(await answer(restarted, askId, PHONE)).toMatchObject({
      ok: true,
      result: { committed: true }
    })
    await vi.waitFor(() => expect(store.get(proposal.proposalId)?.status).toBe('applied'))
    expect(await answer(restarted, askId, PHONE)).toMatchObject({
      ok: true,
      result: { committed: false }
    })
    expect(writes).toEqual(['b1'])
    after.close()
  })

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
