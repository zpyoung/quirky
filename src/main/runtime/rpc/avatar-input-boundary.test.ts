import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setAvatarSessionIdProvider } from '../../avatar/avatar-session-identity'
import { refuseAvatarBoundary } from './avatar-input-boundary'
import type { RpcRequest } from './core'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'
import { DESKTOP_RPC_CALLER } from './rpc-caller-identity'

const AVATAR = 'agent-session-0123456789abcdef0123456789abcdef'
const OTHER = 'agent-session-fedcba9876543210fedcba9876543210'

type SessionParams = (sessionId: string) => Record<string, unknown>

const bySessionId: SessionParams = (sessionId) => ({ sessionId })
// mutations name their session inside the envelope, not at the top level
const byEnvelope: SessionParams = (sessionId) => ({ envelope: { sessionId } })
const bySessionIds: SessionParams = (sessionId) => ({ sessionIds: [OTHER, sessionId] })

const INPUT_AND_CONTROL: [string, SessionParams][] = [
  ['agentSession.send', byEnvelope],
  ['agentSession.cancel', byEnvelope],
  ['agentSession.rewind', byEnvelope],
  ['agentSession.conversationCommand', byEnvelope],
  ['agentSession.fork', byEnvelope],
  ['agentSession.switchHarness', byEnvelope],
  ['agentSession.queuedMessageUpdate', byEnvelope],
  ['agentSession.queuedMessageSend', byEnvelope],
  ['agentSession.queuedMessageDelete', byEnvelope],
  ['agentSession.queuedMessageMove', byEnvelope],
  ['agentSession.queuedMessagesResume', byEnvelope],
  ['agentSession.queuedMessageEditHold', bySessionId],
  ['agentSession.respondToApproval', bySessionId],
  ['agentSession.respondToQuestion', bySessionId],
  ['agentSession.setOption', bySessionId],
  ['agentSession.continueInterrupted', bySessionId],
  ['agentSession.acknowledgeAttention', bySessionId],
  ['agentSession.hold', bySessionId],
  ['agentSession.release', bySessionId],
  ['agentSession.close', bySessionId],
  ['agentSession.reveal', bySessionId],
  ['agentSession.regenerateName', bySessionId],
  ['agentSession.unsubscribe', bySessionId],
  ['agentSession.restartResume', bySessionIds],
  ['agentSession.restartContinue', bySessionIds]
]

const READS = [
  'agentSession.history',
  'agentSession.item',
  'agentSession.subscribe',
  'agentSession.subscribeStatus',
  'agentSession.subscribeTurnCompletions',
  'agentSession.conversationOutline',
  'agentSession.turnDiff',
  'agentSession.options',
  'agentSession.commands',
  'agentSession.currentRequests',
  'agentSession.handoffStatus',
  'agentSession.modelCatalog',
  'agentSession.readVisual',
  'agentSession.readSkillFile'
]

// an agent's CLI reaches the socket with no declared client, which admission names local-cli
const AGENT_CLI: RpcDispatchStreamingOptions | undefined = undefined
const PAIRED_DESKTOP: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'device-desktop',
  clientKind: 'runtime',
  callerScope: { kind: 'runtime-paired', grants: [] }
}
const DESKTOP_UI: RpcDispatchStreamingOptions = { caller: DESKTOP_RPC_CALLER }
const PAIRED_PHONE: RpcDispatchStreamingOptions = {
  pairedDeviceId: 'device-phone',
  clientKind: 'mobile',
  callerScope: { kind: 'mobile' }
}

function request(method: string, params: unknown): RpcRequest {
  return { id: 'rpc_1', authToken: 'token', method, params }
}

describe('avatar input boundary', () => {
  beforeEach(() => {
    setAvatarSessionIdProvider(() => AVATAR)
  })
  afterEach(() => {
    setAvatarSessionIdProvider(null)
  })

  describe.each([
    ['an agent CLI', AGENT_CLI],
    ['a paired desktop', PAIRED_DESKTOP]
  ])("from %s, which can't prove a person", (_label, transport) => {
    it.each(INPUT_AND_CONTROL)("refuses %s on the avatar's session", (method, params) => {
      expect(refuseAvatarBoundary(request(method, params(AVATAR)), transport)).toEqual(
        expect.any(String)
      )
    })

    it.each(INPUT_AND_CONTROL)('leaves %s on any other session alone', (method, params) => {
      expect(refuseAvatarBoundary(request(method, params(OTHER)), transport)).toBeNull()
    })

    it.each(READS)("admits %s on the avatar's session", (method) => {
      expect(refuseAvatarBoundary(request(method, { sessionId: AVATAR }), transport)).toBeNull()
    })
  })

  describe.each([
    ['the desktop UI', DESKTOP_UI],
    ['a paired phone', PAIRED_PHONE]
  ])('from %s', (_label, transport) => {
    it.each(INPUT_AND_CONTROL)("admits %s on the avatar's session", (method, params) => {
      expect(refuseAvatarBoundary(request(method, params(AVATAR)), transport)).toBeNull()
    })

    it.each(READS)("admits %s on the avatar's session", (method) => {
      expect(refuseAvatarBoundary(request(method, { sessionId: AVATAR }), transport)).toBeNull()
    })

    it("still refuses a request that names the avatar's session as its caller", () => {
      const claimed = {
        ...request('agentSession.history', { sessionId: AVATAR }),
        caller: { agentSessionId: AVATAR }
      }
      expect(refuseAvatarBoundary(claimed, transport)).toEqual(expect.any(String))
    })
  })

  it('refuses nothing when no avatar runs', () => {
    setAvatarSessionIdProvider(null)
    for (const [method, params] of INPUT_AND_CONTROL) {
      expect(refuseAvatarBoundary(request(method, params(AVATAR)), AGENT_CLI)).toBeNull()
    }
  })
})
