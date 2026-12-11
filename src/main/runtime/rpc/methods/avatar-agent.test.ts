import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalSubmission } from '../../../../shared/agent-session-journal-types'
import {
  AVATAR_MESSAGE_HEADER,
  type AvatarAgentPresence
} from '../../../../shared/avatar/avatar-agent-contract'
import { AVATAR_AGENT_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import { RUNTIME_CAPABILITIES } from '../../../../shared/protocol-version'
import {
  avatarTerminalWriteLog,
  bindAvatarTerminalInputReader
} from '../../../avatar/avatar-agent-presence'
import { AvatarDatabase } from '../../../avatar/avatar-database'
import { AvatarHold } from '../../../avatar/avatar-hold'
import { AvatarHoldFeed } from '../../../avatar/avatar-hold-feed'
import { createInboxStoreHoldPersistence } from '../../../avatar/avatar-hold-persistence'
import { createAvatarStores } from '../../../avatar/avatar-stores'
import { avatarFocusStore } from '../../../avatar/avatar-focus-store'
import { fakeHost, type FakeHost } from '../../../avatar/avatar-runtime.test-fixture'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcContext } from '../core'
import type { RpcCallerIdentity } from '../rpc-caller-identity'
import { AVATAR_AGENT_METHODS } from './avatar-agent'
import { bindAvatarInbox } from './avatar-inbox'

const hostRef: { current: FakeHost | null } = { current: null }

vi.mock(
  '../../../native-chat/agent-session-wire/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getStructuredAgentSessionHost: () => hostRef.current?.host ?? null
  })
)

const PAIRED_HOST: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'avatar-host' }
const PAIRED_PHONE_CONTEXT = { caller: PAIRED_HOST, clientKind: 'mobile' } as const
const PAIRED_RUNTIME_CONTEXT = { caller: PAIRED_HOST, clientKind: 'runtime' } as const

const SESSION = 'claude_worker_1'
const NOW = 1_765_000_000_000

function submission(overrides: Partial<AgentJournalSubmission>): AgentJournalSubmission {
  return {
    clientMessageId: 'msg-1',
    fence: 7,
    payloadFingerprint: 'fp',
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: NOW,
    resolvedAt: NOW,
    ...overrides
  }
}

describe('avatarAgent methods', () => {
  let runtime: QuirkyRuntimeService
  let host: FakeHost

  async function call(
    name: 'avatarAgent.message' | 'avatarAgent.liaisonMessage' | 'avatarAgent.presence',
    params: Record<string, unknown>,
    context: Partial<RpcContext> = PAIRED_RUNTIME_CONTEXT
  ): Promise<unknown> {
    const method = AVATAR_AGENT_METHODS.find((candidate) => candidate.name === name)
    if (!method?.params) {
      throw new Error(`Method not found: ${name}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: params were parsed by this method's own schema.
    return method.handler(method.params.parse(params) as never, { runtime, ...context })
  }

  beforeEach(() => {
    runtime = new QuirkyRuntimeService()
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
    host = fakeHost()
    hostRef.current = host
    bindAvatarTerminalInputReader((ptyId) => runtime.terminalRunFacts.readLastInputAt(ptyId))
  })
  afterEach(() => {
    hostRef.current = null
    avatarFocusStore().drop('conn-1')
    vi.restoreAllMocks()
  })

  it('is published by every host as a runtime capability', () => {
    expect(RUNTIME_CAPABILITIES).toContain(AVATAR_AGENT_CAPABILITY)
  })

  describe('callers', () => {
    it.each<[string, Partial<RpcContext>]>([
      ['no caller identity', {}],
      ['the local CLI an agent runs', { caller: { kind: 'local-cli' } }],
      ['the desktop UI', { caller: { kind: 'desktop' } }],
      ['a paired phone', PAIRED_PHONE_CONTEXT]
    ])('refuses %s on avatar agent methods', async (_name, context) => {
      await expect(
        call(
          'avatarAgent.message',
          { sessionId: SESSION, text: 'hi', operationId: 'op-1' },
          context
        )
      ).rejects.toMatchObject({ code: 'unauthorized', reason: 'caller_not_allowed' })
      await expect(
        call('avatarAgent.presence', { target: { kind: 'chat', sessionId: SESSION } }, context)
      ).rejects.toMatchObject({ code: 'unauthorized', reason: 'caller_not_allowed' })
      await expect(
        call(
          'avatarAgent.liaisonMessage',
          { workstreamId: 'ws1', text: 'hi', operationId: 'op-1' },
          context
        )
      ).rejects.toMatchObject({ code: 'unauthorized', reason: 'caller_not_allowed' })

      expect(host.raw.send).not.toHaveBeenCalled()
    })
  })

  it('refuses an authenticated paired device that does not hold the live avatar lease', async () => {
    const { database, inbox } = createAvatarStores(new AvatarDatabase(':memory:'))
    const hold = new AvatarHold({
      hostId: 'local',
      persistence: createInboxStoreHoldPersistence(inbox),
      deliver: async () => true,
      hasReceipt: () => false,
      now: () => 1,
      setTimer: () => () => {}
    })
    const feed = new AvatarHoldFeed(hold)
    bindAvatarInbox(runtime, { hold, feed })
    try {
      hold.setPresence({ avatarHostId: 'desktop', holderDeviceId: 'other-device', expiresAt: 2 })
      await expect(
        call('avatarAgent.liaisonMessage', { workstreamId: 'ws1', text: 'hi', operationId: 'op-1' })
      ).rejects.toMatchObject({ code: 'unauthorized', reason: 'caller_not_allowed' })
      expect(runtime.ensureStructuredAgentSessionHost).not.toHaveBeenCalled()
      expect(host.raw.send).not.toHaveBeenCalled()
    } finally {
      feed.dispose()
      hold.dispose()
      database.close()
    }
  })

  describe('avatarAgent.message', () => {
    it('queues the text under the avatar header, attributed to the avatar, with the caller operation id', async () => {
      const result = await call('avatarAgent.message', {
        sessionId: SESSION,
        text: 'Run the migration first',
        operationId: 'op-77'
      })

      expect(result).toEqual({ queued: true })
      const [caller, mutation] = host.raw.send.mock.calls[0]!
      expect(caller).toEqual({ callerKey: 'avatar-agent-message' })
      expect(mutation).toMatchObject({
        envelope: { sessionId: SESSION, clientOperationId: 'op-77' },
        body: {
          from: { kind: 'agent', senders: [{ name: 'Avatar' }] }
        }
      })
      expect(mutation.body.blocks[0]!.text).toBe(
        `${AVATAR_MESSAGE_HEADER}\nRun the migration first`
      )
    })

    it('refuses a chat this host has no record of and sends nothing', async () => {
      vi.spyOn(host.host.deps.store, 'getRecord').mockReturnValue(null)

      await expect(
        call('avatarAgent.message', { sessionId: SESSION, text: 'hi', operationId: 'op-1' })
      ).rejects.toMatchObject({ code: 'conflict', reason: 'avatar_verb_refused' })

      expect(host.raw.send).not.toHaveBeenCalled()
    })

    it('refuses when the chat rejects the send', async () => {
      host.raw.send.mockResolvedValueOnce({
        ok: true,
        value: {
          clientMessageId: 'op-1',
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send reads only the dispatch state and reason.
          submission: {
            clientMessageId: 'op-1',
            dispatchState: 'rejected',
            reason: 'chat closed'
          } as never
        }
      })

      await expect(
        call('avatarAgent.message', { sessionId: SESSION, text: 'hi', operationId: 'op-1' })
      ).rejects.toMatchObject({
        reason: 'avatar_verb_refused',
        message: expect.stringContaining('chat closed')
      })
    })
  })

  describe('avatarAgent.presence', () => {
    it("returns when a person last sent the chat something, not the avatar's or an agent's sends", async () => {
      host.journal.submissions = [
        submission({ clientMessageId: 'person', origin: 'client', submittedAt: NOW - 90_000 }),
        submission({
          clientMessageId: 'avatar',
          origin: 'host',
          source: { kind: 'agent' },
          submittedAt: NOW - 10_000
        })
      ]

      const presence = await call('avatarAgent.presence', {
        target: { kind: 'chat', sessionId: SESSION }
      })

      expect(presence).toEqual({
        lastPersonInputAt: NOW - 90_000,
        focused: false
      } satisfies AvatarAgentPresence)
    })

    it('returns null when no person has sent the chat anything', async () => {
      const presence = await call('avatarAgent.presence', {
        target: { kind: 'chat', sessionId: SESSION }
      })

      expect(presence).toEqual({ lastPersonInputAt: null, focused: false })
    })

    it('reads a terminal person input and leaves out what the avatar wrote', async () => {
      vi.spyOn(runtime, 'resolveLeafForHandle').mockReturnValue({ ptyId: 'pty-1' })
      const facts = runtime.terminalRunFacts
      facts.recordSpawnCommit({ id: 'pty-1' })
      facts.recordInput('pty-1', 'driving', 'ls\r', NOW - 60_000)
      avatarTerminalWriteLog().noteAvatarWrite('pty-1', NOW - 5_000)
      facts.recordInput('pty-1', 'driving', 'From your avatar:\nhi\r', NOW - 4_500)

      const presence = await call('avatarAgent.presence', {
        target: { kind: 'terminal', handle: 'term_1' }
      })

      expect(presence).toEqual({ lastPersonInputAt: NOW - 60_000, focused: false })
    })

    it('counts a person typing after the avatar wrote', async () => {
      vi.spyOn(runtime, 'resolveLeafForHandle').mockReturnValue({ ptyId: 'pty-2' })
      const facts = runtime.terminalRunFacts
      facts.recordSpawnCommit({ id: 'pty-2' })
      avatarTerminalWriteLog().noteAvatarWrite('pty-2', NOW - 20_000)
      facts.recordInput('pty-2', 'driving', 'hello\r', NOW - 20_000 + 500)
      facts.recordInput('pty-2', 'driving', 'y\r', NOW - 3_000)

      const presence = await call('avatarAgent.presence', {
        target: { kind: 'terminal', handle: 'term_2' }
      })

      expect(presence).toEqual({ lastPersonInputAt: NOW - 3_000, focused: false })
    })

    it('reports no person input for a worker and includes focus on the target', async () => {
      const target = { kind: 'worker', runId: 'run1', workerId: 'w1' } as const
      avatarFocusStore().report('conn-1', target, Date.now())

      const presence = await call('avatarAgent.presence', { target })

      expect(presence).toEqual({ lastPersonInputAt: null, focused: true })
    })
  })
})
