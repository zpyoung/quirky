import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session-wire-refusals'
import { LedgerError } from '../../../../shared/ledger'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/agent-session-runtime-capabilities'
import type { AgentSessionPeerOf } from '../../../../shared/consult/consult-peer-record'
import { RPC_PARAMS_BY_METHOD } from '../../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type {
  ConsultCaller,
  ConsultService
} from '../../../native-chat/consult/consult-service-contract'
import { eraseRpcMethods, type RpcContext } from '../core'
import { SESSION_CALLER_ONLY_METHODS } from '../orchestration-session-caller'
import { MOBILE_AGENT_SESSION_RPC_METHODS } from '../../runtime-rpc/runtime-rpc-mobile-agent-session-methods'
import { classifyRuntimeLongPoll } from '../../runtime-rpc/runtime-rpc-long-poll'
import { STRUCTURED_AGENT_SESSION_CONSULT_METHODS } from './structured-agent-session-consult'
import { CONSULT_METHODS } from './structured-agent-session-gate-classification.test-fixture'

const LEAD = 'session-alpha'
const PEER = 'session-peer'
const OTHER = 'session-other'

const LEAD_ONLY = ['start', 'wait', 'openPoint'].map((name) => `agentSession.consult.${name}`)
const OWNER_OR_LEAD = ['stopPeer', 'roster'].map((name) => `agentSession.consult.${name}`)
const OWNER_ONLY = [
  'ownerSend',
  'retry',
  'startFresh',
  'markOpen',
  'resolve',
  'continueToLead',
  'debate.start',
  'debate.control',
  'debate.destinations',
  'debate.export',
  'debate.saveDecision'
].map((name) => `agentSession.consult.${name}`)

const PARAMS: Record<string, unknown> = Object.fromEntries(
  CONSULT_METHODS.map((entry) => [entry.method, entry.params])
)

const PEER_OF: AgentSessionPeerOf = {
  leadSessionId: OTHER,
  peerKey: 'saved:peer-1',
  peer: {
    name: 'neon',
    agent: 'omp',
    model: 'neon-2',
    effort: 'high',
    color: 'peer-1',
    harnessVersion: null
  },
  lastContextItemId: null,
  retiredAt: null
}

type FakeConsults = { [K in keyof ConsultService]: ReturnType<typeof vi.fn> }

function fakeConsults(): FakeConsults {
  const ok = (value: Record<string, unknown> = {}) =>
    vi.fn(async () => ({ ok: true as const, ...value }))
  return {
    start: ok({ consultId: 'consult-1' }),
    wait: ok({ status: 'pending', consultId: 'consult-1', instruction: 'resume' }),
    openPoint: ok({ openPointId: 'point-1' }),
    ownerSend: ok({ consultId: 'consult-2' }),
    retry: ok(),
    stopPeer: ok(),
    startFresh: ok(),
    markOpen: ok({ openPointId: 'point-2' }),
    resolve: ok(),
    continueToLead: ok(),
    debateStart: ok({ debateId: 'debate-1' }),
    debateControl: ok(),
    debateDestinations: ok({ destinations: [] }),
    debateExport: ok({ reference: 'note-5' }),
    debateSaveDecision: ok({ decisionId: 'decision-1' }),
    roster: ok({ peers: [] })
  }
}

let consults: FakeConsults
let peerOfBySession: Record<string, AgentSessionPeerOf>
let fenceBySession: Record<string, number>

beforeEach(() => {
  consults = fakeConsults()
  peerOfBySession = { [PEER]: PEER_OF }
  fenceBySession = {}
  const host = {
    sessionAgent: () => 'claude',
    consults,
    deps: {
      store: {
        getRecord: (sessionId: string) => ({
          sessionId,
          peerOf: peerOfBySession[sessionId],
          lease: { runtimeFence: fenceBySession[sessionId] ?? 1 }
        })
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the consult methods use only sessionAgent, consults and deps.store.getRecord of the host.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
})

afterEach(() => setStructuredAgentSessionHost(null))

type Caller = 'lead' | 'peer' | 'other-chat' | 'cli' | 'desktop' | 'phone'

function contextFor(caller: Caller): RpcContext {
  const session =
    caller === 'lead' ? LEAD : caller === 'peer' ? PEER : caller === 'other-chat' ? OTHER : null
  const transport =
    caller === 'desktop'
      ? { caller: { kind: 'desktop' } }
      : caller === 'phone'
        ? {
            caller: { kind: 'paired-device', deviceId: 'phone-1' },
            clientKind: 'mobile',
            clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
          }
        : {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the consult methods read only orchestrationCaller, caller, clientKind and the runtime's host installer.
  return {
    runtime: { ensureStructuredAgentSessionHost: vi.fn(async () => undefined) },
    ...transport,
    ...(session ? { orchestrationCaller: { sessionId: session } } : {})
  } as unknown as RpcContext
}

async function run(
  name: string,
  caller: Caller,
  envelope: { sessionId?: string; expectedRuntimeFence?: number } = {}
): Promise<unknown> {
  const method = eraseRpcMethods(STRUCTURED_AGENT_SESSION_CONSULT_METHODS).find(
    (each) => each.name === name
  )
  if (!method?.params) {
    throw new Error(`no method ${name}`)
  }
  const params = PARAMS[name]
  const withEnvelope =
    params !== null && typeof params === 'object' && 'envelope' in params
      ? { ...params, envelope: { ...Object(params.envelope), ...envelope } }
      : params
  return method.handler(method.params.parse(withEnvelope), contextFor(caller))
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a refusal')
    },
    (caught: unknown) => caught
  )
}

async function refusal(promise: Promise<unknown>): Promise<LedgerError> {
  const error = await rejection(promise)
  if (!(error instanceof LedgerError)) {
    throw new Error('expected a LedgerError')
  }
  return error
}

const SERVICE_CALL: Record<string, keyof ConsultService> = {
  'agentSession.consult.ownerSend': 'ownerSend',
  'agentSession.consult.retry': 'retry',
  'agentSession.consult.startFresh': 'startFresh',
  'agentSession.consult.markOpen': 'markOpen',
  'agentSession.consult.resolve': 'resolve',
  'agentSession.consult.continueToLead': 'continueToLead',
  'agentSession.consult.debate.start': 'debateStart',
  'agentSession.consult.debate.control': 'debateControl',
  'agentSession.consult.debate.destinations': 'debateDestinations',
  'agentSession.consult.debate.export': 'debateExport',
  'agentSession.consult.debate.saveDecision': 'debateSaveDecision',
  'agentSession.consult.stopPeer': 'stopPeer',
  'agentSession.consult.roster': 'roster'
}

function serviceCallFor(name: string): ReturnType<typeof vi.fn> {
  const key = SERVICE_CALL[name]
  if (!key) {
    throw new Error(`no service call for ${name}`)
  }
  return consults[key]
}

function untouched(): void {
  for (const call of Object.values(consults)) {
    expect(call).not.toHaveBeenCalled()
  }
}

describe('the consult method table', () => {
  it('declares every method once, with a catalog entry, and wires lead and phone access', () => {
    const names = STRUCTURED_AGENT_SESSION_CONSULT_METHODS.map((method) => method.name)
    expect([...names].sort()).toEqual([...LEAD_ONLY, ...OWNER_OR_LEAD, ...OWNER_ONLY].sort())
    expect(CONSULT_METHODS.map((entry) => entry.method).sort()).toEqual([...names].sort())
    for (const name of names) {
      expect(Object.hasOwn(RPC_PARAMS_BY_METHOD, name), name).toBe(true)
    }

    expect(
      [...SESSION_CALLER_ONLY_METHODS].filter((name) => name.includes('.consult.')).sort()
    ).toEqual([...LEAD_ONLY, ...OWNER_OR_LEAD].sort())
    const phone: readonly string[] = MOBILE_AGENT_SESSION_RPC_METHODS
    expect([...OWNER_ONLY, ...OWNER_OR_LEAD].filter((name) => !phone.includes(name))).toEqual([])
    expect(LEAD_ONLY.filter((name) => phone.includes(name))).toEqual([])
  })

  it('keeps a consult wait alive as a long poll', () => {
    expect(
      classifyRuntimeLongPoll({
        id: '1',
        authToken: 'token',
        method: 'agentSession.consult.wait',
        params: {}
      })
    ).toBe('wait')
  })
})

describe('the lead-side methods', () => {
  it.each([...LEAD_ONLY, ...OWNER_OR_LEAD])(
    '%s refuses a peer before the service sees it',
    async (name) => {
      const error = await refusal(run(name, 'peer'))

      expect(error.code).toBe('caller-is-peer')
      expect(error.message).toContain("Peers can't start consults")
      untouched()
    }
  )

  it('refuses a session that was a peer even after it was retired', async () => {
    peerOfBySession[PEER] = { ...PEER_OF, retiredAt: 5 }

    expect((await refusal(run('agentSession.consult.start', 'peer'))).code).toBe('caller-is-peer')
  })

  it.each(LEAD_ONLY)('%s refuses a caller that is not a chat session', async (name) => {
    expect((await refusal(run(name, 'cli'))).code).toBe('session-refused')
    untouched()
  })

  it.each(['agentSession.consult.start', 'agentSession.consult.openPoint'])(
    '%s refuses a chat acting for another lead',
    async (name) => {
      expect((await refusal(run(name, 'other-chat'))).code).toBe('session-refused')
      untouched()
    }
  )

  it('start hands the service the lead as caller and answers with the consult id', async () => {
    expect(await run('agentSession.consult.start', 'lead')).toEqual({ consultId: 'consult-1' })
    const caller: ConsultCaller = { kind: 'agent', sessionId: LEAD }
    expect(consults.start).toHaveBeenCalledWith(
      expect.objectContaining({ leadSessionId: LEAD, brief: 'Is this safe?' }),
      caller
    )
  })

  it('wait answers with the bare envelope and leaves the starting-lead check to the service', async () => {
    expect(await run('agentSession.consult.wait', 'other-chat')).toEqual({
      status: 'pending',
      consultId: 'consult-1',
      instruction: 'resume'
    })
    expect(consults.wait).toHaveBeenCalledWith(expect.anything(), {
      kind: 'agent',
      sessionId: OTHER
    })
  })

  it('carries a service refusal as its reason and detail', async () => {
    consults.start.mockResolvedValueOnce({
      ok: false,
      reason: 'peer-unavailable',
      detail: "Claude Code isn't installed on this host"
    })

    const error = await refusal(run('agentSession.consult.start', 'lead'))

    expect(error.code).toBe('peer-unavailable')
    expect(error.message).toBe("Claude Code isn't installed on this host")
  })
})

describe('the owner-side methods', () => {
  it.each([...OWNER_ONLY])('%s refuses an agent CLI, even the lead', async (name) => {
    expect((await refusal(run(name, 'lead'))).code).toBe('unauthorized')
    untouched()
  })

  it.each(
    [...OWNER_ONLY, ...OWNER_OR_LEAD].flatMap((name) => [
      [name, 'desktop'],
      [name, 'phone']
    ])
  )('%s reaches the service as the owner from the %s', async (name, caller) => {
    await run(name, caller === 'desktop' ? 'desktop' : 'phone')

    expect(serviceCallFor(name)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'owner' })
    )
  })

  it.each(OWNER_OR_LEAD)('%s also admits the lead, as itself', async (name) => {
    await run(name, 'lead')

    expect(serviceCallFor(name)).toHaveBeenCalledWith(expect.anything(), {
      kind: 'agent',
      sessionId: LEAD
    })
  })

  it.each(OWNER_OR_LEAD)('%s refuses a chat acting for another lead', async (name) => {
    expect((await refusal(run(name, 'other-chat'))).code).toBe('session-refused')
    untouched()
  })
})

it.each(['destinations', 'export'])(
  'binds the debate %s call to the authenticated phone',
  async (operation) => {
    const name = `agentSession.consult.debate.${operation}`
    await run(name, 'phone')
    expect(serviceCallFor(name)).toHaveBeenCalledWith(expect.anything(), {
      kind: 'owner',
      transport: { kind: 'paired-device', subject: 'phone-1' }
    })
  }
)

describe('the owner envelope', () => {
  const OWNER_WRITES = [...OWNER_ONLY, 'agentSession.consult.stopPeer']

  it.each(OWNER_WRITES)('%s admits a peer tab of this lead at the peer fence', async (name) => {
    peerOfBySession[PEER] = { ...PEER_OF, leadSessionId: LEAD }
    fenceBySession[PEER] = 4

    await run(name, 'desktop', { sessionId: PEER, expectedRuntimeFence: 4 })

    expect(serviceCallFor(name)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: 'owner' })
    )
  })

  it('admits a retired peer tab of this lead, so its own Start fresh still lands', async () => {
    peerOfBySession[PEER] = { ...PEER_OF, leadSessionId: LEAD, retiredAt: 9 }

    await run('agentSession.consult.startFresh', 'desktop', { sessionId: PEER })

    expect(consults.startFresh).toHaveBeenCalled()
  })

  it.each(OWNER_WRITES)('%s refuses a peer tab of another lead', async (name) => {
    expect((await refusal(run(name, 'desktop', { sessionId: PEER }))).code).toBe('session-refused')
    untouched()
  })

  it.each(OWNER_WRITES)('%s refuses an unrelated chat', async (name) => {
    expect((await refusal(run(name, 'phone', { sessionId: OTHER }))).code).toBe('session-refused')
    untouched()
  })

  it.each(OWNER_WRITES)('%s refuses a stale fence on the session it names', async (name) => {
    fenceBySession[LEAD] = 3

    const error = await rejection(run(name, 'desktop', { expectedRuntimeFence: 2 }))

    expect(isAgentSessionRefusalError(error) && error.refusal.details).toEqual({
      reason: 'fenceStale',
      currentFence: 3
    })
    untouched()
  })

  it('leaves the lead CLI stopping its own peers unfenced', async () => {
    fenceBySession[LEAD] = 7

    await run('agentSession.consult.stopPeer', 'lead', { expectedRuntimeFence: 1 })

    expect(consults.stopPeer).toHaveBeenCalledWith(expect.anything(), {
      kind: 'agent',
      sessionId: LEAD
    })
  })
})

describe('an abandoned wait', () => {
  it('answers pending once the caller hangs up, so its long-poll slot is freed', async () => {
    consults.wait.mockReturnValueOnce(new Promise(() => {}))
    const method = eraseRpcMethods(STRUCTURED_AGENT_SESSION_CONSULT_METHODS).find(
      (each) => each.name === 'agentSession.consult.wait'
    )
    const controller = new AbortController()
    const answer = method?.handler(
      { consultId: 'consult-1' },
      { ...contextFor('lead'), signal: controller.signal }
    )

    controller.abort()

    await expect(answer).resolves.toEqual({
      status: 'pending',
      consultId: 'consult-1',
      instruction: 'quirky consult wait --id consult-1'
    })
  })
})
