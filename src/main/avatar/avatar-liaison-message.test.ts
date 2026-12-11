import { describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { AvatarGateError } from './avatar-gate-contract'
import { AVATAR_LOCAL_HOST_ID, AvatarRpcCallError } from './avatar-rpc-port'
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

  it('refuses a stopped liaison and sends nothing', async () => {
    const { send, host } = messenger(workstream('stopped'))

    const error = await gateError(send('ws1', 'hello'))

    expect(error.code).toBe('avatar_verb_refused')
    expect(error.message).toBe("That workstream's liaison isn't running.")
    expect(host.raw.send).not.toHaveBeenCalled()
  })

  it('reads the running liaison after the session host is ready, and preserves the forwarded operation ID', async () => {
    const host = fakeHost()
    const record = workstream('running')
    const read = vi.fn(() => record)
    const send = createAvatarLiaisonMessenger({
      workstream: read,
      host: async () => {
        expect(read).not.toHaveBeenCalled()
        return host.host
      },
      avatarSessionId: () => null
    })
    await send('ws1', 'Please share a status update.', 'op-from-peer')
    expect(host.raw.send).toHaveBeenCalledWith(
      { callerKey: AVATAR_LIAISON_CALLER_KEY },
      expect.objectContaining({
        envelope: expect.objectContaining({
          sessionId: LIAISON,
          clientOperationId: 'op-from-peer'
        }),
        body: expect.objectContaining({ from: expect.objectContaining({ kind: 'agent' }) })
      })
    )
  })
})

describe('liaison_message through the gate', () => {
  const PAIRED_SEND = {
    verb: 'liaison_message',
    args: { workstreamId: 'ws1', text: 'Please share a status update.' },
    host: REMOTE_HOST
  }

  function pairedHarness(messageLiaison: (workstreamId: string, text: string) => Promise<void>) {
    const harness = createGateHarness(inboxTurn([]), { messageLiaison })
    harness.rpc.on(REMOTE_HOST, 'workstream.get', () => ({
      workstream: { id: 'ws1', members: [] }
    }))
    return harness
  }

  it('does not send to either host when you decline the remote hold', async () => {
    const messageLiaison = vi.fn(async () => {})
    const harness = pairedHarness(messageLiaison)
    harness.floor.outcome = 'declined'
    const declined = await gateError(harness.gate.invoke(SESSION_ID, PAIRED_SEND))
    expect(declined.code).toBe('avatar_floor_declined')
    expect(harness.floor.holds[0]).toMatchObject({
      reasons: ['out-of-scope'],
      prompts: [PAIRED_SEND.args.text]
    })
    expect(harness.rpc.mutations()).toEqual([])
    expect(messageLiaison).not.toHaveBeenCalled()
  })

  it('forwards only to the paired owner after approval, with no same-id local fallback', async () => {
    const messageLiaison = vi.fn(async () => {})
    const harness = pairedHarness(messageLiaison)
    expect(await harness.gate.invoke(SESSION_ID, PAIRED_SEND)).toEqual({ result: { sent: true } })
    expect(harness.rpc.mutations()).toEqual([
      {
        hostId: REMOTE_HOST,
        method: 'avatarAgent.liaisonMessage',
        params: { ...PAIRED_SEND.args, operationId: expect.any(String) }
      }
    ])
    expect(messageLiaison).not.toHaveBeenCalled()
  })

  it('reports an older owner without falling back to a raw chat send', async () => {
    const messageLiaison = vi.fn(async () => {})
    const harness = pairedHarness(messageLiaison)
    harness.rpc.on(REMOTE_HOST, 'avatarAgent.liaisonMessage', () => {
      throw new AvatarRpcCallError('method_not_found', 'Unsupported')
    })
    const result = await gateError(harness.gate.invoke(SESSION_ID, PAIRED_SEND))
    expect(result.code).toBe('avatar_verb_refused')
    expect(harness.rpc.mutations().map(({ method }) => method)).toEqual([
      'avatarAgent.liaisonMessage'
    ])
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
