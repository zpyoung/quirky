import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { isAvatarSession, setAvatarSessionIdProvider } from '../../avatar/avatar-session-identity'
import { refuseAvatarBoundary } from './avatar-input-boundary'
import type { RpcRequest } from './core'
import type { RpcDispatchStreamingOptions } from './dispatcher-stream-options'
import { RPC_PARAMS_BY_METHOD } from '../../../shared/rpc-contract/rpc-params-catalog.generated'
import { DESKTOP_RPC_CALLER } from './rpc-caller-identity'

const AVATAR = 'agent-session-0123456789abcdef0123456789abcdef'
const OTHER = 'agent-session-fedcba9876543210fedcba9876543210'

const RETIRED = 'agent-session-00112233445566778899aabbccddeeff'
const HOME = 'avatar-home-folder'

type SessionParams = (sessionId: string) => Record<string, unknown>

const bySessionId: SessionParams = (sessionId) => ({ sessionId })
// consult calls name the chat they act on as its lead
const byLeadSessionId: SessionParams = (leadSessionId) => ({ leadSessionId })
// mutations name their session inside the envelope, not at the top level
const byEnvelope: SessionParams = (sessionId) => ({ envelope: { sessionId } })
const bySessionIds: SessionParams = (sessionId) => ({ sessionIds: [OTHER, sessionId] })
const byWorkspace: SessionParams = (sessionId) => ({
  workspaceId: sessionId === AVATAR ? HOME : 'other-folder'
})
const byLocation: SessionParams = (sessionId) => ({
  location: { workspaceId: sessionId === AVATAR ? HOME : 'other-folder' }
})

/** The params shapes a method's schema accepts, as the `{key: schema}` maps of each object form. */
function objectShapes(schema: unknown): Record<string, unknown>[] {
  if (schema instanceof z.ZodUnion) {
    return schema.options.flatMap(objectShapes)
  }
  return schema instanceof z.ZodObject ? [schema.shape] : []
}

/** Every way a method's params can name a session or the workspace it lives in. */
function sessionNamings(schema: unknown): SessionParams[] {
  const namings = new Set<SessionParams>()
  for (const shape of objectShapes(schema)) {
    const found: [boolean, SessionParams][] = [
      ['sessionId' in shape, bySessionId],
      ['leadSessionId' in shape, byLeadSessionId],
      [objectShapes(shape.envelope).some((envelope) => 'sessionId' in envelope), byEnvelope],
      ['sessionIds' in shape, bySessionIds],
      ['workspaceId' in shape, byWorkspace],
      [objectShapes(shape.location).some((location) => 'workspaceId' in location), byLocation]
    ]
    for (const [named, naming] of found) {
      if (named) {
        namings.add(naming)
      }
    }
  }
  return [...namings]
}

const AGENT_SESSION_METHODS = Object.entries(RPC_PARAMS_BY_METHOD).filter(([method]) =>
  method.startsWith('agentSession.')
)

// methods whose params can't name a session; a new session field moves one out of this list
const SESSIONLESS = [
  'agentSession.agents',
  'agentSession.consult.wait',
  'agentSession.createSupport',
  'agentSession.subscribeAvailability',
  'agentSession.subscribeStatus',
  'agentSession.subscribeTurnCompletions'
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

const INPUT_AND_CONTROL: [string, SessionParams][] = AGENT_SESSION_METHODS.filter(
  ([method]) => !READS.includes(method)
).flatMap(([method, schema]) =>
  sessionNamings(schema).map((naming): [string, SessionParams] => [method, naming])
)

const CONSULT = INPUT_AND_CONTROL.filter(([method]) => method.startsWith('agentSession.consult.'))
const OWNER_INPUT_AND_CONTROL = INPUT_AND_CONTROL.filter(
  ([method]) => !CONSULT.some(([m]) => m === method)
)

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
    setAvatarSessionIdProvider({
      currentSessionId: () => AVATAR,
      protectsSession: (sessionId) => sessionId === AVATAR || sessionId === RETIRED,
      homeWorkspaceIds: () => [HOME]
    })
  })
  afterEach(() => {
    setAvatarSessionIdProvider(null)
  })

  it('protects older home chats without assigning them the avatar role', () => {
    setAvatarSessionIdProvider({
      currentSessionId: () => AVATAR,
      isInAvatarHome: (sessionId) => sessionId === OTHER
    })
    expect(isAvatarSession(OTHER)).toBe(false)
    expect(
      refuseAvatarBoundary(request('agentSession.cancel', { sessionId: OTHER }), AGENT_CLI)
    ).toEqual(expect.any(String))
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
    it.each(OWNER_INPUT_AND_CONTROL)("admits %s on the avatar's session", (method, params) => {
      expect(refuseAvatarBoundary(request(method, params(AVATAR)), transport)).toBeNull()
    })

    // the avatar never leads a consult, so an owner call naming it would spawn peers into its turns
    it.each(CONSULT)("refuses %s on the avatar's session", (method, params) => {
      expect(refuseAvatarBoundary(request(method, params(AVATAR)), transport)).toEqual(
        expect.any(String)
      )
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

  it('walks every registered agentSession method: a read, a session-naming method, or sessionless', () => {
    const named = new Set(INPUT_AND_CONTROL.map(([method]) => method))
    const unnamed = AGENT_SESSION_METHODS.map(([method]) => method).filter(
      (method) => !READS.includes(method) && !named.has(method)
    )
    expect(unnamed).toEqual(SESSIONLESS.filter((method) => !READS.includes(method)))
    expect(CONSULT.map(([method]) => method)).toContain('agentSession.consult.debate.start')
    for (const method of [
      'agentSession.sleepWorkspace',
      'agentSession.ensure',
      'agentSession.create',
      'agentSession.brainstorm.submit',
      'agentSession.view.open'
    ]) {
      expect(named.has(method)).toBe(true)
    }
  })

  it.each([
    'agentSession.restartResume',
    'agentSession.restartContinue',
    'agentSession.restartResumableDismiss'
  ])('refuses %s with sessionIds left out, which takes every offered session', (method) => {
    expect(refuseAvatarBoundary(request(method, {}), AGENT_CLI)).toEqual(expect.any(String))
    expect(refuseAvatarBoundary(request(method, {}), DESKTOP_UI)).toBeNull()
  })

  it("refuses a session the avatar replaced, as a target and as a caller's claim", () => {
    expect(isAvatarSession(RETIRED)).toBe(false)
    expect(
      refuseAvatarBoundary(request('agentSession.send', byEnvelope(RETIRED)), AGENT_CLI)
    ).toEqual(expect.any(String))
    const claimed = {
      ...request('agentSession.history', { sessionId: OTHER }),
      caller: { agentSessionId: RETIRED }
    }
    expect(refuseAvatarBoundary(claimed, DESKTOP_UI)).toEqual(expect.any(String))
  })

  it('refuses nothing when no avatar runs', () => {
    setAvatarSessionIdProvider(null)
    for (const [method, params] of INPUT_AND_CONTROL) {
      expect(refuseAvatarBoundary(request(method, params(AVATAR)), AGENT_CLI)).toBeNull()
    }
  })
})
