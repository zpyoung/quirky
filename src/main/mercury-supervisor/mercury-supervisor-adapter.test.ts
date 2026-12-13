// Main decides which chats run on Mercury: the adapter starts only a session that the Avatar or a
// Bot runtime bound, on a profile that is ready, and it touches no owner before both hold.

import { describe, expect, it, vi } from 'vitest'
import {
  MERCURY_SUPERVISOR_AGENT,
  mercuryBlockText,
  type MercuryProfileReadiness
} from '../../shared/mercury-profiles'
import { emptyMercuryPolicyGrant } from '../mercury/mercury-execution-policy'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import {
  MercurySupervisorAdapter,
  type MercurySupervisorChat,
  type MercurySupervisorProfiles
} from './mercury-supervisor-adapter'
import {
  MercurySessionUnboundError,
  type MercurySupervisorSession
} from './mercury-supervisor-sessions'
import { MercuryProfileRefusedError } from '../mercury/mercury-profile-service'
import {
  isAgentSessionPreSpawnError,
  type StructuredAgentSessionAcquireInput
} from '../native-chat/agent-session-wire/structured-agent-session-adapter'

const BOT: MercuryProfileSlot = { quirkyProfileId: 'default', role: 'bot', botId: 'bot-1' }
const OWNER_PID = 4321

function input(sessionId: string) {
  return {
    identity: {
      sessionId,
      workspaceId: 'folder:bot-home',
      hostId: 'local',
      agent: MERCURY_SUPERVISOR_AGENT,
      providerHandle: null
    },
    fence: 1,
    spawnToken: `spawn-${sessionId}`,
    launch: {
      location: {
        executionHostId: 'local' as const,
        wslDistro: null,
        workspaceId: 'bot-home',
        workspaceKind: 'folder' as const
      },
      accountHome: { variable: 'QUIRKY_MERCURY_ROOT', path: '/tmp/mercury' },
      launchDirectory: '/tmp/bot-home'
    }
  }
}

function harness(options: {
  bound?: Record<string, MercurySupervisorSession>
  readiness?: MercuryProfileReadiness
  installed?: boolean
}) {
  const chat: MercurySupervisorChat = {
    subscribe: vi.fn(() => () => {}),
    submit: vi.fn(),
    rows: vi.fn(() => []),
    admissions: vi.fn(() => []),
    openPrompts: vi.fn(() => []),
    cancel: vi.fn(),
    flush: vi.fn(),
    respondToApproval: vi.fn(),
    answerClarification: vi.fn()
  }
  const openChat = vi.fn(async () => chat)
  const client = vi.fn(async () => ({
    ownerPid: OWNER_PID,
    chat: openChat,
    recordedAdmissions: vi.fn(async () => [])
  }))
  const profiles: MercurySupervisorProfiles = {
    readiness: vi.fn((): MercuryProfileReadiness => options.readiness ?? { state: 'ready' }),
    ref: vi.fn((slot: MercuryProfileSlot) => ({ executionHostId: 'host-scope', ...slot })),
    record: vi.fn(),
    openOwnerTurn: vi.fn()
  }
  const adapter = new MercurySupervisorAdapter({
    agent: MERCURY_SUPERVISOR_AGENT,
    resolveSession: (sessionId) => options.bound?.[sessionId] ?? null,
    profiles: () => (options.installed === false ? null : profiles),
    sessions: () => ({ client }),
    readProcessStartTime: async () => 1_700_000_000_000,
    logger: { warn: () => {}, error: () => {} }
  })
  return { adapter, client, openChat, profiles }
}

describe('Mercury supervisor launch boundary', () => {
  it('refuses a chat main never bound to the Avatar or a Bot before touching any profile or owner', async () => {
    const h = harness({})

    const refusal = await h.adapter.acquire(input('generic-chat')).catch((error: unknown) => error)

    expect(isAgentSessionPreSpawnError(refusal)).toBe(true)
    expect(Reflect.get(Object(refusal), 'cause')).toBeInstanceOf(MercurySessionUnboundError)
    expect(h.profiles.readiness).not.toHaveBeenCalled()
    expect(h.client).not.toHaveBeenCalled()
    expect(h.openChat).not.toHaveBeenCalled()
  })

  it('refuses a bound chat on a host without Mercury profiles, or one whose profile is blocked', async () => {
    const bound: Record<string, MercurySupervisorSession> = {
      'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'none' }
    }
    const uninstalled = harness({ bound, installed: false })
    await expect(uninstalled.adapter.acquire(input('bot-chat'))).rejects.toMatchObject({
      reason: 'runtimeNotInstalled'
    })
    expect(uninstalled.client).not.toHaveBeenCalled()
    expect(uninstalled.openChat).not.toHaveBeenCalled()

    const blocked = harness({ bound, readiness: { state: 'blocked', reason: 'consent-required' } })
    const refusal = await blocked.adapter
      .acquire(input('bot-chat'))
      .catch((error: unknown) => error)
    const cause: unknown = Reflect.get(Object(refusal), 'cause')
    expect(cause).toBeInstanceOf(MercuryProfileRefusedError)
    expect(Reflect.get(Object(cause), 'reason')).toEqual({
      state: 'blocked',
      reason: 'consent-required'
    })
    // the chat shows the same charge-confirmation text Settings does
    expect(Reflect.get(Object(refusal), 'message')).toBe(mercuryBlockText('consent-required'))
    expect(blocked.client).not.toHaveBeenCalled()
    expect(blocked.openChat).not.toHaveBeenCalled()
  })

  it("opens a bound Bot chat on that bot's own profile with the tool-free grant and the owner as its process", async () => {
    const h = harness({
      bound: { 'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'none' } }
    })

    const acquired = await h.adapter.acquire(input('bot-chat'))

    expect(h.client).toHaveBeenCalledExactlyOnceWith(
      { executionHostId: 'host-scope', ...BOT },
      emptyMercuryPolicyGrant('bot')
    )
    expect(h.openChat).toHaveBeenCalledExactlyOnceWith('bot-chat', {
      title: 'Helper · Home',
      cwd: '/tmp/bot-home'
    })
    expect(acquired.process).toMatchObject({ pid: OWNER_PID, hostId: 'local' })
    // the owner serves the profile's other chats too, so recovery may never signal it
    expect(h.adapter.providerProcessShared(MERCURY_SUPERVISOR_AGENT)).toBe(true)
    expect(h.adapter.providerProcessShared('claude')).toBe(false)
  })

  it('refuses a launch on another host before touching any profile or owner', async () => {
    const h = harness({
      bound: { 'bot-chat': { slot: BOT, title: 'Helper · Home', tools: 'propose' } }
    })
    const local = input('bot-chat')
    const remote: StructuredAgentSessionAcquireInput = {
      ...local,
      launch: {
        ...local.launch,
        location: { ...local.launch.location, executionHostId: 'runtime:build-box' }
      }
    }

    const refusal = await h.adapter.acquire(remote).catch((error: unknown) => error)

    expect(isAgentSessionPreSpawnError(refusal)).toBe(true)
    expect(h.profiles.readiness).not.toHaveBeenCalled()
    expect(h.client).not.toHaveBeenCalled()
  })
})
