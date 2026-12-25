import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import { HOST_TEST_NOW } from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { REST_TEST_CALLER } from '../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import {
  MODEL,
  CLAUDE_SESSION,
  CHAT,
  events,
  budgets,
  costs,
  plugin,
  rig,
  detachForRestart,
  envelope,
  dispatch,
  start,
  running,
  read,
  turn,
  write,
  rest,
  restart,
  expectRefusedStart,
  installPluginChatRig
} from './plugin-chat-test-rig'

installPluginChatRig()

describe('starting a chat with limits', () => {
  it('needs its own contract', async () => {
    const input = { ...CHAT, limits: { activeMs: 60_000 } }
    await expect(dispatch('sessions.startChat', input, plugin(['sessions.chats']))).rejects.toThrow(
      'unsupported_contract'
    )
    expect(rig.store.listRecords()).toEqual([])
  })

  it.each([
    {
      name: 'an agent whose cost it cannot limit',
      chat: { agent: 'codex', model: 'gpt-5' },
      code: 'limit_unsupported',
      reason: "Quirky can't limit what Codex spends. It can only limit the time."
    },
    { name: 'an unnamed model', chat: { model: undefined }, code: 'model_unpriced' },
    {
      name: 'a model without a price',
      chat: { model: 'claude-future-99' },
      code: 'model_unpriced'
    }
  ])('refuses a cost limit for $name and starts nothing', async ({ chat, code, reason }) => {
    expect(await start({ ...chat, limits: { costMicros: 1_000_000 } })).toMatchObject({
      status: 'refused',
      code,
      ...(reason ? { reason } : {})
    })
    expect(rig.store.listRecords()).toEqual([])
  })

  it.each([
    { name: 'a shorter time', limits: { activeMs: 30_000 } },
    { name: 'a cost limit too', limits: { activeMs: 60_000, costMicros: 1_000_000 } },
    { name: 'no limit', limits: undefined }
  ])('refuses a repeat that asks for $name, which the chat would not keep', async ({ limits }) => {
    const first = { limits: { activeMs: 60_000 } }
    const sessionId = await running(first.limits)

    expect(await start({ limits })).toMatchObject({ status: 'refused', code: 'launch_failed' })
    expect(await start(first)).toMatchObject({ status: 'started', sessionId })
    expect(rig.store.listRecords()).toHaveLength(1)
  })

  it('limits the time of any agent', async () => {
    const sessionId = await running({ activeMs: 60_000 }, { agent: 'codex', model: 'gpt-5' })

    expect((await read(sessionId)).limits).toEqual({
      costMicros: null,
      costEnforcement: 'none',
      deadlineAt: HOST_TEST_NOW + 60_000,
      endedBy: null,
      overrunMicros: null
    })
  })
})

describe('the cost limit', () => {
  it('gives each process only what is left, also after the count began again', async () => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    await turn(sessionId, 'turn-2', costs(0.2))
    expect(await read(sessionId)).toMatchObject({
      cost: { micros: 700_000, quality: 'estimated', isComplete: true },
      limits: { costMicros: 1_000_000, costEnforcement: 'between-replies', overrunMicros: 0 }
    })
    await rest(sessionId)

    await write(sessionId, 'Go on')

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(budgets()).toEqual([1, 0.3])
  })

  it.each([
    { name: 'past the limit', usd: 1.25, overrunMicros: 250_000 },
    {
      name: 'before the limit, as a lower budget of the person makes it',
      usd: 0.9,
      overrunMicros: 0
    }
  ])('ends the chat for good when the agent stops for its budget $name', async (spent) => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', { state: 'failed', ...costs(spent.usd) })

    events()?.budgetSpent?.()

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({
        state: 'ended',
        agentEnded: true,
        limits: { endedBy: 'cost', overrunMicros: spent.overrunMicros }
      })
    )
    await expectRefusedStart(sessionId, 'Go on')
  })

  it('starts nothing once a turn ended without telling its cost', async () => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    await turn(sessionId, 'turn-2')
    expect((await read(sessionId)).limits).toMatchObject({ overrunMicros: null })
    await rest(sessionId)

    await expectRefusedStart(sessionId, 'Go on')
  })

  it('starts nothing once the limit is spent, also when the agent never said so', async () => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', costs(1.1))
    await rest(sessionId)

    await expectRefusedStart(sessionId, 'Go on')
  })

  it('starts nothing after a crash before the agent answered a message', async () => {
    rig.adapter.dispatch.mockResolvedValue({ state: 'admitted' })
    const sessionId = await running({ costMicros: 1_000_000 })
    await restart({ quit: false })
    await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('ended'))

    await expectRefusedStart(sessionId, 'Go on')
  })
})

describe('the time limit', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      now: HOST_TEST_NOW,
      toFake: ['Date', 'setTimeout', 'clearTimeout']
    })
  })

  const startTurn = (sessionId: string) =>
    turn(sessionId, 'turn-1', { state: 'running', completedAt: undefined })

  it('stops the agent at its deadline, counted from the request, for good', async () => {
    const sessionId = await running({ activeMs: 60_000 })
    await startTurn(sessionId)
    const { deadlineAt } = (await read(sessionId)).limits!
    await vi.advanceTimersByTimeAsync(deadlineAt! - Date.now() - 1)
    expect(await read(sessionId)).toMatchObject({ state: 'working', limits: { endedBy: null } })

    await vi.advanceTimersByTimeAsync(1)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: 'time' } })
    )
    await expectRefusedStart(sessionId, 'Go on')
  })

  it('stops an agent that finished before its deadline without calling its work cut short', async () => {
    const sessionId = await running({ activeMs: 60_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    expect((await read(sessionId)).state).toBe('idle')

    await vi.advanceTimersByTimeAsync(60_000)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: null } })
    )
    await expectRefusedStart(sessionId, 'Go on')
  })

  it('stops the agent soon after a sleep that the deadline fell in', async () => {
    const sessionId = await running({ activeMs: 3_600_000 })
    await startTurn(sessionId)
    vi.setSystemTime(HOST_TEST_NOW + 3_700_000)

    await vi.advanceTimersByTimeAsync(30_000)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: 'time' } })
    )
  })

  it('stops an agent that waits for a person at the deadline', async () => {
    const sessionId = await running({ activeMs: 60_000 })
    await startTurn(sessionId)
    events()?.appendItem(
      { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'approval-1' },
      {
        kind: 'approval',
        title: 'Run it?',
        detail: null,
        options: [{ id: 'yes', label: 'Yes' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await rig.host.flushStreamedEvents(sessionId)
    expect((await read(sessionId)).state).toBe('waiting')

    await vi.advanceTimersByTimeAsync(60_000)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: 'time' } })
    )
  })

  it('stops an agent that is still starting at the deadline', async () => {
    rig.adapter.acquire.mockImplementation(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
    )
    const result = await start({ limits: { activeMs: 60_000 } })
    const sessionId = result.status === 'started' ? result.sessionId : ''
    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledOnce())

    await vi.advanceTimersByTimeAsync(60_000)

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy: 'time' } })
    )
    expect(rig.adapter.acquire).toHaveBeenCalledOnce()
  })

  it('stops an agent again until it is proven gone, and never calls it ended before', async () => {
    rig.adapter.closeSession.mockResolvedValue(false)
    const sessionId = await running({ activeMs: 60_000 })
    await startTurn(sessionId)
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() => expect(rig.adapter.closeSession).toHaveBeenCalled())
    expect(rig.store.getRecord(sessionId)?.launchBounds?.endedBy).toBe('time')
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() =>
      expect(rig.adapter.closeSession.mock.calls.length).toBeGreaterThanOrEqual(2)
    )
    expect(await read(sessionId)).toMatchObject({ agentEnded: false })
    expect((await read(sessionId)).state).not.toBe('ended')

    rig.adapter.closeSession.mockResolvedValue(true)
    await vi.advanceTimersByTimeAsync(20_000)

    await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('ended'))
  })

  it.each([
    { name: 'the deadline has passed', now: HOST_TEST_NOW + 61_000, endedBy: 'time' },
    { name: 'time is left', now: HOST_TEST_NOW + 1_000, endedBy: 'app-closed' }
  ])('stops an agent that outlived a crash when $name', async ({ now, endedBy }) => {
    const sessionId = await running({ activeMs: 60_000 })
    await startTurn(sessionId)
    vi.setSystemTime(now)
    let isAlive = true
    const stopOwnerProcess = vi.fn(() => {
      isAlive = false
    })

    await restart({
      quit: false,
      stopOwnerProcess,
      probeOwner: async () =>
        isAlive
          ? { outcome: 'identity-matched', matchedOn: ['process-start-time'] }
          : { outcome: 'pid-absent' }
    })

    await vi.waitFor(async () =>
      expect(await read(sessionId)).toMatchObject({ state: 'ended', limits: { endedBy } })
    )
    expect(stopOwnerProcess).toHaveBeenCalledWith(4242, 'SIGTERM')
    expect(rig.adapter.acquire).toHaveBeenCalledOnce()
  })

  it('leaves a chat alone that a person goes on with while another one is being stopped', async () => {
    const outlived = await running({ activeMs: 600_000 })
    await startTurn(outlived)
    const rested = await running({ activeMs: 600_000 }, { operationId: 'trial-2' })
    await turn(rested, 'turn-2', costs(0.5))
    await rest(rested)
    let isAlive = true
    const stopping = Promise.withResolvers<void>()
    const stopOwnerProcess = vi.fn()
    await restart({
      quit: false,
      stopOwnerProcess,
      probeOwner: async ({ sessionId }) => {
        if (sessionId === outlived && stopOwnerProcess.mock.calls.length > 0) {
          await stopping.promise
        }
        return sessionId === outlived && isAlive
          ? { outcome: 'identity-matched', matchedOn: ['process-start-time'] }
          : { outcome: 'pid-absent' }
      }
    })
    await vi.waitFor(() => expect(stopOwnerProcess).toHaveBeenCalled())
    await write(rested, 'Go on')
    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(3))
    await vi.waitFor(() => expect(rig.host.loadedSessionIds()).toContain(rested))

    isAlive = false
    stopping.resolve()

    await vi.waitFor(async () =>
      expect(await read(outlived)).toMatchObject({
        state: 'ended',
        limits: { endedBy: 'app-closed' }
      })
    )
    expect(await read(rested)).toMatchObject({ agentEnded: false, limits: { endedBy: null } })
  })
})

describe('quitting', () => {
  const workingTurn = async (limits: object | undefined) => {
    const sessionId = await running(limits)
    await turn(sessionId, 'turn-1', { state: 'running', completedAt: undefined })
    return sessionId
  }

  it.each([
    { name: 'leaves a chat without limits working', limits: undefined, detached: 1 },
    { name: 'stops a chat with a limit', limits: { activeMs: 600_000 }, detached: 0 }
  ])('$name in the background service', async ({ limits, detached }) => {
    const { acquire } = rig.adapter
    const direct = acquire.getMockImplementation()
    acquire.mockImplementation(async (input) => {
      const acquired = await direct!(input)
      const relay = { protocolVersion: 1, daemonInstance: 'daemon-1', relayId: 'relay-1' }
      return { ...acquired, process: { ...acquired.process, relay } }
    })
    await workingTurn(limits)

    await rig.host.flushAllStreamedEvents()

    expect(detachForRestart).toHaveBeenCalledTimes(detached)
  })

  it.each([
    { name: 'offers to continue a chat without limits', limits: undefined, offers: 1 },
    { name: 'never offers one with a limit', limits: { activeMs: 600_000 }, offers: 0 }
  ])('$name', async ({ limits, offers }) => {
    await workingTurn(limits)

    await restart()

    expect(await rig.host.restartResume.list()).toHaveLength(offers)
  })

  const quitInTurn = async () => {
    const sessionId = await workingTurn({ activeMs: 600_000 })
    await restart()
    return sessionId
  }

  it('ends a limited chat in the middle of its turn and says why', async () => {
    const sessionId = await quitInTurn()

    expect(await read(sessionId)).toMatchObject({
      state: 'ended',
      agentEnded: true,
      limits: { endedBy: 'app-closed' }
    })
    expect(rig.adapter.acquire).toHaveBeenCalledOnce()
  })

  it('lets a person go on while time is left', async () => {
    const sessionId = await quitInTurn()

    await write(sessionId, 'Go on')

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect((await read(sessionId)).limits).toMatchObject({ endedBy: null })
  })

  it('does not call a chat ended by the app when its work was done', async () => {
    const sessionId = await running({ activeMs: 600_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    await restart()

    expect((await read(sessionId)).limits).toMatchObject({ endedBy: null })
  })
})

describe('changes that would escape a limit', () => {
  it('refuses /clear, another model, a rewind and another agent', async () => {
    const sessionId = await running({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-1', costs(0.5))
    const limited = { ok: false, refusal: { details: { reason: 'limitedChat' } } }

    expect(
      await rig.host.conversationCommand(REST_TEST_CALLER, {
        command: 'clear',
        envelope: envelope(sessionId, 'agentSession.conversationCommand', { command: 'clear' })
      })
    ).toMatchObject(limited)
    const model = { key: 'model', value: 'claude-haiku-4-5' }
    expect(
      await rig.host.setOption(REST_TEST_CALLER, {
        ...model,
        envelope: envelope(sessionId, 'agentSession.setOption', model)
      })
    ).toMatchObject(limited)
    expect(await write(sessionId, 'Go on', { model: model.value })).toMatchObject(limited)
    const target = { itemId: 'item-1', expectedEpoch: 'epoch-1' }
    expect(
      await rig.host.rewind(REST_TEST_CALLER, {
        ...target,
        envelope: envelope(sessionId, 'agentSession.rewind', target)
      })
    ).toMatchObject({ ok: false, refusal: { details: { rewindReason: 'unsupported' } } })
    const change = { agent: 'codex', interrupt: 'none', carryPrompts: false } as const
    expect(
      await rig.host.switchHarness(
        REST_TEST_CALLER,
        { ...change, envelope: envelope(sessionId, 'agentSession.switchHarness', change) },
        {
          resolveAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/host/.codex' }),
          accountHomeResolves: async () => true
        }
      )
    ).toMatchObject({ status: 'refused' })
    expect(rig.store.getRecord(sessionId)).toMatchObject({
      provider: 'claude',
      options: { model: MODEL }
    })
  })
})
