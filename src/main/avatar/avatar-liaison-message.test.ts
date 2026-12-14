import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { MERCURY_SUPERVISOR_AGENT } from '../../shared/mercury-profiles'
import type { BotTrigger } from '../bots/bot-trigger-queue'
import { bindMercuryBotIntake } from '../mercury-supervisor/mercury-supervisor-chat-intake'
import { AvatarGateError } from './avatar-gate-contract'
import { AVATAR_LOCAL_HOST_ID } from './avatar-rpc-port'
import { REMOTE_HOST, SESSION_ID, createGateHarness, inboxTurn } from './avatar-gate.test-fixture'
import { AVATAR_LIAISON_CALLER_KEY, createAvatarLiaisonMessenger } from './avatar-liaison-message'
import { fakeHost } from './avatar-runtime.test-fixture'

const LIAISON = 'claude_liaison_1'
const AVATAR = 'claude_avatar_1'

function workstream(liaisonState: 'running' | 'stopped'): Workstream {
  return {
    id: 'ws1',
    schemaVersion: 1,
    name: 'ACME-412 checkout tax',
    slug: 'acme-412',
    ownerHostId: 'local',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: null,
    branchBase: 'you/acme-412',
    settings: { workerCap: 4, defaultWorkerAgent: null, liaisonEnabled: true },
    home: { hostId: 'local', workspaceKey: 'folder:home1', folderPath: '/tmp/home' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 'claude_orchestrator_1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run1',
    members: [],
    todos: [],
    activity: [],
    liaison: {
      agent: 'claude',
      model: null,
      agentSessionId: LIAISON,
      providerSessionId: null,
      runId: 'run2',
      state: liaisonState,
      restarts: []
    }
  }
}

async function gateError(promise: Promise<unknown>): Promise<AvatarGateError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  if (!(error instanceof AvatarGateError)) {
    throw new Error(`expected an AvatarGateError, got ${String(error)}`)
  }
  return error
}

describe('createAvatarLiaisonMessenger', () => {
  function messenger(record: Workstream): {
    send: (workstreamId: string, text: string) => Promise<void>
    host: ReturnType<typeof fakeHost>
  } {
    const host = fakeHost()
    return {
      host,
      send: createAvatarLiaisonMessenger({
        workstream: () => record,
        host: async () => host.host,
        avatarSessionId: () => AVATAR,
        now: () => Date.parse('2026-12-07T10:00:00.000Z')
      })
    }
  }

  it("sends into the liaison's chat as a host turn the avatar signs", async () => {
    const { send, host } = messenger(workstream('running'))

    await send('ws1', 'Hold the merge until QA signs off')

    expect(host.raw.send).toHaveBeenCalledTimes(1)
    const [caller, mutation] = host.raw.send.mock.calls[0]!
    // a user send would carry `userSend`; the host's own caller key is the host origin
    expect(caller).toEqual({ callerKey: AVATAR_LIAISON_CALLER_KEY })
    expect(mutation).toMatchObject({
      envelope: { sessionId: LIAISON, expectedRuntimeFence: 7 },
      body: {
        from: {
          kind: 'agent',
          senders: [{ name: 'Avatar', party: { quirkySessionId: AVATAR } }]
        }
      }
    })
    const text = mutation.body.blocks[0]!.text
    expect(text).toContain("From the user's avatar, on the user's behalf")
    expect(text).toContain('Hold the merge until QA signs off')
  })

  describe('a liaison chat that runs on Mercury', () => {
    afterEach(() => bindMercuryBotIntake(null))

    function onMercury(chat: { id: string; botId: string; kind: 'home' } | null) {
      const delivered: { occurrenceKey: string; trigger: BotTrigger }[] = []
      bindMercuryBotIntake({
        chatBySession: (sessionId) => (sessionId === LIAISON ? chat : null),
        getBot: (botId) => ({ id: botId, name: 'Scout', deletedAt: null }),
        engine: () => 'mercury',
        admits: () => ({ ok: true }),
        deliver: async (occurrence) => {
          delivered.push(occurrence)
          return chat
        }
      })
      const sending = messenger(workstream('running'))
      // the liaison's session record names the Mercury chat agent as its provider
      Object.assign(sending.host.host.deps.store, {
        getRecord: () => ({ lease: { runtimeFence: 7 }, provider: MERCURY_SUPERVISOR_AGENT })
      })
      return { ...sending, delivered }
    }

    it("goes to the bot's own metered intake, never straight into the chat", async () => {
      const { send, host, delivered } = onMercury({ id: 'chat-1', botId: 'bot-1', kind: 'home' })

      await send('ws1', 'Hold the merge until QA signs off')

      expect(host.raw.send).not.toHaveBeenCalled()
      expect(delivered).toHaveLength(1)
      expect(delivered[0]!.occurrenceKey).toMatch(/^avatar-chat:/)
      expect(delivered[0]!.trigger).toMatchObject({
        botId: 'bot-1',
        kind: 'avatar',
        chatId: 'chat-1'
      })
      expect(delivered[0]!.trigger.text).toContain('Hold the merge until QA signs off')
    })

    it("is refused, with nothing sent, when it isn't a bot's current chat", async () => {
      const { send, host, delivered } = onMercury(null)

      const error = await gateError(send('ws1', 'hello'))

      expect(error.code).toBe('avatar_verb_refused')
      expect(error.message).toContain("isn't a bot's current conversation")
      expect(host.raw.send).not.toHaveBeenCalled()
      expect(delivered).toEqual([])
    })
  })

  it('refuses a stopped liaison and sends nothing', async () => {
    const { send, host } = messenger(workstream('stopped'))

    const error = await gateError(send('ws1', 'hello'))

    expect(error.code).toBe('avatar_verb_refused')
    expect(error.message).toBe("That workstream's liaison isn't running.")
    expect(host.raw.send).not.toHaveBeenCalled()
  })
})

describe('liaison_message through the gate', () => {
  it('sends nothing when the gate refuses a remote host or you decline the hold', async () => {
    const messageLiaison = vi.fn(async () => {})
    const harness = createGateHarness(inboxTurn([]), { messageLiaison })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workstream.get', () => ({
      workstream: { id: 'ws1', members: [] }
    }))

    const remote = await gateError(
      harness.gate.invoke(SESSION_ID, {
        verb: 'liaison_message',
        args: { workstreamId: 'ws1', text: 'hi' },
        host: REMOTE_HOST
      })
    )
    harness.floor.outcome = 'declined'
    const declined = await gateError(
      harness.gate.invoke(SESSION_ID, {
        verb: 'liaison_message',
        args: { workstreamId: 'ws1', text: 'hi' }
      })
    )

    expect(remote.code).toBe('avatar_verb_refused')
    expect(declined.code).toBe('avatar_floor_declined')
    expect(harness.floor.holds[0]?.reasons).toContain('out-of-scope')
    expect(messageLiaison).not.toHaveBeenCalled()
  })

  it('sends once you approve the hold', async () => {
    const messageLiaison = vi.fn(async () => {})
    const harness = createGateHarness(inboxTurn([]), { messageLiaison })
    harness.rpc.on(AVATAR_LOCAL_HOST_ID, 'workstream.get', () => ({
      workstream: { id: 'ws1', members: [] }
    }))

    const answer = await harness.gate.invoke(SESSION_ID, {
      verb: 'liaison_message',
      args: { workstreamId: 'ws1', text: 'hi' }
    })

    expect(answer).toEqual({ result: { sent: true } })
    expect(messageLiaison).toHaveBeenCalledWith('ws1', 'hi')
  })
})
