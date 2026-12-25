import { rmSync } from 'node:fs'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import type { SessionChildEvent } from '../../shared/plugins/session-children'
import { sessionContinueChatResult } from '../../shared/plugins/session-continuation'
import { REST_TEST_THREAD } from '../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import { savedConversationProblem } from './plugin-chat-conversation'
import { PluginChildTasks } from './plugin-child-task-owner'
import { PluginExecutionLeaseRegistry } from './plugin-execution-leases'
import {
  budgets,
  catalog,
  CHAT,
  CLAUDE_SESSION,
  costs,
  dispatch,
  events,
  installPluginChatRig,
  owner,
  plugin,
  read,
  rest,
  restart,
  rig,
  running,
  saveConversation,
  start,
  transcript,
  turn,
  WORKTREE,
  write
} from './plugin-chat-test-rig'
import { workflowIdentity } from './plugin-workflow-identity'
import { PluginWorkflowStore } from './plugin-workflow-store'

installPluginChatRig()

async function goOn(
  sessionId: string,
  overrides = {},
  ...rest: [ReturnType<typeof plugin>?, object?]
) {
  return sessionContinueChatResult.parse(
    await dispatch(
      'sessions.continueChat',
      {
        operationId: 'repair-1',
        projectKey: 'project:a',
        sessionId,
        prompt: 'Go on',
        ...overrides
      },
      ...rest
    )
  )
}

/** A chat whose agent has finished its first turn and still runs. */
async function idle(limits?: object, overrides = {}): Promise<string> {
  saveConversation()
  const sessionId = await running(limits, overrides)
  await turn(sessionId, 'turn-1', costs(0.4))
  await vi.waitFor(async () => expect((await read(sessionId)).state).toBe('idle'))
  return sessionId
}

async function sentTexts(sessionId: string): Promise<string[]> {
  const { items } = await rig.host.journalSnapshot(sessionId)
  return items.flatMap(({ body }) =>
    body.kind === 'message' && body.role === 'user'
      ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
}

describe('continuing a chat', () => {
  it('sends one message however often it is asked, also after a restart', async () => {
    const sessionId = await idle()

    const both = await Promise.all([goOn(sessionId), goOn(sessionId)])
    expect(both).toEqual([
      { status: 'continued', sessionId },
      { status: 'continued', sessionId }
    ])
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    await restart()
    expect(await goOn(sessionId)).toMatchObject({ status: 'continued' })

    expect(await sentTexts(sessionId)).toEqual(['Fix it', 'Go on'])
    expect(rig.adapter.acquire).toHaveBeenCalledOnce()
    expect((await read(sessionId)).hasOtherMessages).toBe(false)
  })

  it('refuses another message under the same operation', async () => {
    const sessionId = await idle()
    await goOn(sessionId)

    expect(await goOn(sessionId, { prompt: 'Start over' })).toMatchObject({
      status: 'refused',
      code: 'operation_reused'
    })
    expect(await sentTexts(sessionId)).toEqual(['Fix it', 'Go on'])
  })

  it('takes a second message only once the first is answered', async () => {
    const sessionId = await idle()

    const [first, second] = await Promise.all([
      goOn(sessionId),
      goOn(sessionId, { operationId: 'repair-2' })
    ])

    expect(first).toMatchObject({ status: 'continued' })
    expect(second).toMatchObject({ status: 'refused', code: 'not_ready' })
  })

  it('starts the agent again in the conversation it had', async () => {
    const sessionId = await idle()
    await rest(sessionId)

    expect(await goOn(sessionId)).toMatchObject({ status: 'continued' })

    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    expect(rig.adapter.acquire.mock.calls[1]?.[0].identity.sessionId).toBe(sessionId)
  })

  it('starts no agent after a stop that came while the message was sent', async () => {
    const sessionId = await idle()
    const sending = Promise.withResolvers<void>()
    const maySend = Promise.withResolvers<void>()
    const { send } = rig.host
    vi.spyOn(rig.host, 'send').mockImplementation(async (...sent) => {
      sending.resolve()
      await maySend.promise
      return send(...sent)
    })
    const continued = goOn(sessionId)
    await sending.promise
    const stopped = dispatch('sessions.stop', {
      operationId: 'stop-1',
      projectKey: 'project:a',
      sessionId
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    maySend.resolve()

    await Promise.all([continued, stopped])

    expect((await read(sessionId)).agentEnded).toBe(true)
  })

  it('says when the agent never got the message', async () => {
    const sessionId = await idle()
    await rest(sessionId)
    rig.adapter.acquire.mockRejectedValue(new Error('no agent'))
    await goOn(sessionId)

    await vi.waitFor(async () =>
      expect(await goOn(sessionId)).toEqual({
        status: 'continued',
        sessionId,
        promptDelivered: false
      })
    )
    expect(await sentTexts(sessionId)).toEqual(['Fix it', 'Go on'])
  })

  it('sends the message of a call that ended before it could, even a week later', async () => {
    const sessionId = await idle()
    vi.spyOn(rig.host, 'send').mockRejectedValueOnce(new Error('quit'))
    await expect(goOn(sessionId)).rejects.toThrow('quit')
    expect(await sentTexts(sessionId)).toEqual(['Fix it'])
    const later = Date.now() + 7 * 86_400_000
    vi.setSystemTime(later)
    rig.clock.now = later
    await restart()

    expect(await goOn(sessionId)).toMatchObject({ status: 'continued' })
    expect(await sentTexts(sessionId)).toEqual(['Fix it', 'Go on'])
    expect((await read(sessionId)).hasOtherMessages).toBe(false)
  })

  it('refuses a chat of another plugin', async () => {
    const sessionId = await idle()
    const other = plugin(['sessions.chats', 'sessions.continue'], 'other')

    expect(await goOn(sessionId, {}, other)).toMatchObject({ status: 'refused', code: 'not_found' })
    expect(await sentTexts(sessionId)).toEqual(['Fix it'])
  })

  it('never answers a request for permission', async () => {
    const sessionId = await idle()
    events()?.appendItem(
      { provider: 'claude', sessionId: CLAUDE_SESSION, uuid: 'ask' },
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

    expect(await goOn(sessionId)).toMatchObject({ status: 'refused', code: 'not_ready' })
    expect(await sentTexts(sessionId)).toEqual(['Fix it'])
  })

  it("never answers a reply's question, not even once its agent was shut down", async () => {
    const sessionId = await running(undefined, { agent: 'codex', model: 'gpt-5' })
    await turn(sessionId, 'turn-1', { state: 'running', completedAt: undefined })
    events()?.appendItem(
      { provider: 'codex', threadId: REST_TEST_THREAD, turnId: 'turn-1', ordinal: 0 },
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Fixed. Should I also add a test?' }]
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await turn(sessionId, 'turn-1', { outcome: 'success' })
    expect((await read(sessionId)).state).toBe('waiting')
    await rest(sessionId)

    expect(await goOn(sessionId)).toMatchObject({ status: 'refused', code: 'not_ready' })
  })

  it.each([{ prompt: '/clear' }, { prompt: ' /model opus' }])(
    'does not run an agent command: $prompt',
    async ({ prompt }) => {
      const sessionId = await idle()
      expect(await goOn(sessionId, { prompt })).toMatchObject({ code: 'continue_failed' })
      expect(await sentTexts(sessionId)).toEqual(['Fix it'])
    }
  )

  it('refuses a chat a person has cleared', async () => {
    const sessionId = await idle()
    const { store } = rig.host.deps
    await store.transitionHandoff(sessionId, (record) => ({
      ...record,
      conversationCommand: {
        command: 'clear',
        state: 'completed',
        callerKey: 'client-1',
        phase: 'committed',
        operationId: 'clear-1',
        replacementSessionId: 'claude-other'
      }
    }))
    expect(await goOn(sessionId)).toMatchObject({ code: 'conversation_lost' })
  })
})

describe('a conversation that is gone', () => {
  it('is refused instead of begun anew, and only matters once the agent has to start', async () => {
    const sessionId = await idle()
    rmSync(transcript())
    expect(await goOn(sessionId)).toMatchObject({ status: 'continued' })
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    await turn(sessionId, 'turn-2')
    await rest(sessionId)

    expect(await goOn(sessionId, { operationId: 'repair-2' })).toMatchObject({
      status: 'refused',
      code: 'conversation_lost'
    })
    expect(rig.adapter.acquire).toHaveBeenCalledOnce()
    expect(await sentTexts(sessionId)).toEqual(['Fix it', 'Go on'])
  })

  it('is refused for Codex too', async () => {
    const sessionId = await running(undefined, { agent: 'codex', model: 'gpt-5' })
    await turn(sessionId, 'turn-1')
    await rest(sessionId)
    expect(await goOn(sessionId)).toMatchObject({
      code: 'conversation_lost',
      reason: "The conversation of this chat isn't saved where Codex would look for it now."
    })
  })

  it('is assumed for an agent whose conversations Quirky cannot check', async () => {
    const record = rig.store.getRecord(await idle())
    expect(
      await savedConversationProblem(
        { resolveStructuredAgentAccountHome: () => Promise.reject(new Error('unused')) },
        { ...record!, provider: 'grok' }
      )
    ).toMatch(/^Quirky can't check that Grok/)
  })
})

describe('the limits of a continued chat', () => {
  it('gives the next agent only what is left', async () => {
    const sessionId = await idle({ costMicros: 1_000_000 })
    await rest(sessionId)

    await goOn(sessionId)

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(budgets()).toEqual([1, 0.6])
  })

  it('ends an agent that still runs to lower its cost limit', async () => {
    const sessionId = await idle({ costMicros: 1_000_000 })

    expect(await goOn(sessionId, { costMicros: 700_000 })).toMatchObject({ status: 'continued' })

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(budgets()).toEqual([1, expect.closeTo(0.3)])
    expect((await read(sessionId)).limits).toMatchObject({ costMicros: 700_000, endedBy: null })
  })

  it('leaves the old limit and sends nothing when the agent cannot be ended', async () => {
    const sessionId = await idle({ costMicros: 1_000_000 })
    vi.spyOn(rig.host, 'close').mockResolvedValue()

    expect(await goOn(sessionId, { costMicros: 700_000 })).toMatchObject({ code: 'not_ready' })

    expect((await read(sessionId)).limits).toMatchObject({ costMicros: 1_000_000 })
    expect(await sentTexts(sessionId)).toEqual(['Fix it'])
  })

  it('leaves the old limit to an agent that a person started meanwhile', async () => {
    const sessionId = await idle({ costMicros: 1_000_000 })
    const close = rig.host.close.bind(rig.host)
    vi.spyOn(rig.host, 'close').mockImplementationOnce(async (...closing) => {
      await close(...closing)
      await write(sessionId, 'Me first')
      await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    })

    expect(await goOn(sessionId, { costMicros: 700_000 })).toMatchObject({ code: 'not_ready' })

    expect((await read(sessionId)).limits).toMatchObject({ costMicros: 1_000_000 })
    expect(await sentTexts(sessionId)).toEqual(['Fix it', 'Me first'])
  })

  it('never cuts off the reply to a person who wrote meanwhile', async () => {
    const sessionId = await idle({ costMicros: 1_000_000 })
    const close = rig.host.close.bind(rig.host)
    vi.spyOn(rig.host, 'close').mockImplementationOnce(async (...closing) => {
      await write(sessionId, 'Me first')
      await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
      await turn(sessionId, 'turn-2', { state: 'running', completedAt: undefined })
      await close(...closing)
    })

    expect(await goOn(sessionId, { costMicros: 700_000 })).toMatchObject({ code: 'not_ready' })

    expect(await read(sessionId)).toMatchObject({
      state: 'working',
      limits: { costMicros: 1_000_000 }
    })
    expect(await sentTexts(sessionId)).toEqual(['Fix it', 'Me first'])
  })

  it('still knows a repeat of its start once its limit was lowered twice', async () => {
    const limits = { costMicros: 1_000_000 }
    const sessionId = await idle(limits)
    await goOn(sessionId, { costMicros: 700_000 })
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    await turn(sessionId, 'turn-2', costs(0.1))
    expect(await goOn(sessionId, { operationId: 'repair-2', costMicros: 600_000 })).toMatchObject({
      status: 'continued'
    })

    expect(await start({ limits })).toMatchObject({ status: 'started', sessionId })
    expect(await start({ limits: { costMicros: 600_000 } })).toMatchObject({
      code: 'operation_reused'
    })
  })

  it('lowers the cost limit of a chat whose agent has ended', async () => {
    const sessionId = await idle({ costMicros: 1_000_000 })
    await rest(sessionId)

    expect(await goOn(sessionId, { costMicros: 700_000 })).toMatchObject({ status: 'continued' })

    await vi.waitFor(() => expect(rig.adapter.acquire).toHaveBeenCalledTimes(2))
    expect(budgets()).toEqual([1, expect.closeTo(0.3)])
  })

  it.each([
    { name: 'a higher total', limits: { costMicros: 1_000_000 }, costMicros: 1_000_001 },
    { name: 'a total where there was none', limits: { activeMs: 60_000 }, costMicros: 1 }
  ])('refuses $name', async ({ limits, costMicros }) => {
    const sessionId = await idle(limits)
    expect(await goOn(sessionId, { costMicros })).toMatchObject({ code: 'limit_raised' })
    expect(await sentTexts(sessionId)).toEqual(['Fix it'])
  })

  it('refuses a total that is spent already, and keeps the one it has', async () => {
    const sessionId = await idle({ costMicros: 1_000_000 })
    expect(await goOn(sessionId, { costMicros: 400_000 })).toMatchObject({ code: 'limit_reached' })
    expect((await read(sessionId)).limits).toMatchObject({ costMicros: 1_000_000 })
  })

  it('refuses a chat whose earlier cost is unknown', async () => {
    const sessionId = await idle({ costMicros: 1_000_000 })
    await turn(sessionId, 'turn-2')
    expect(await goOn(sessionId)).toMatchObject({ code: 'spend_unknown' })
  })

  it('never moves the deadline', async () => {
    const sessionId = await idle({ activeMs: 60_000 })
    const { deadlineAt } = (await read(sessionId)).limits!
    vi.setSystemTime(Date.now() + 30_000)
    await goOn(sessionId)
    expect((await read(sessionId)).limits).toMatchObject({ deadlineAt })
    await turn(sessionId, 'turn-2')
    vi.setSystemTime(Date.now() + 30_000)

    expect(await goOn(sessionId, { operationId: 'repair-2' })).toMatchObject({
      code: 'limit_reached'
    })
  })
})

describe('whether the plugin may still work there', () => {
  it('needs a lease that covers the workspace, with a worker slot left', async () => {
    const leases = new PluginExecutionLeaseRegistry()
    const acquire = (leaseId: string, workspaceId: string) =>
      leases.acquire('lab.evaluations', 'gen-1', {
        projectKey: 'project:a',
        operationId: leaseId,
        leaseId,
        allowedWorkspaceIds: [workspaceId],
        maxConcurrentWorkers: 1,
        allowExpansion: false,
        ttlMs: 60_000
      })
    const sessionId = await idle()
    const leased = (leaseId: string, operationId: string) =>
      goOn(sessionId, { leaseId, operationId }, undefined, { leases })
    acquire('elsewhere', 'repo-a::/work/b')
    expect(await leased('elsewhere', 'a')).toMatchObject({ code: 'lease_denied' })

    acquire('here', WORKTREE)
    expect(await leased('here', 'b')).toMatchObject({ status: 'continued' })
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    await turn(sessionId, 'turn-2')
    expect(await leased('here', 'c')).toMatchObject({ status: 'continued' })
    leases.trackWorkerSession('lab.evaluations', 'here', 'another')
    leases.untrackWorkerSession(sessionId)
    expect(await leased('here', 'd')).toMatchObject({ code: 'lease_denied' })
  })

  it('ends the agent again when the plugin lost its grant while the message was sent', async () => {
    const sessionId = await idle()
    let isRevoked = false
    const { send } = rig.host
    vi.spyOn(rig.host, 'send').mockImplementation((...sent) => {
      isRevoked = true
      return send(...sent)
    })
    const check = () => {
      if (isRevoked) {
        throw new Error('scope_denied')
      }
    }

    await expect(goOn(sessionId, {}, undefined, { check })).rejects.toThrow('scope_denied')

    expect((await read(sessionId)).agentEnded).toBe(true)
  })

  /** A run of the plugin whose child is the chat that `idle` starts. */
  async function childRun() {
    const who = plugin(['sessions.children'])
    const saved = new PluginWorkflowStore(rig.root)
    onTestFinished(() => saved.close())
    const identity = workflowIdentity(who, 'project:a', 'gen-1')
    const childTasks = new PluginChildTasks(who, {
      call: async (method, input) => saved.run(identity, method, input),
      sessions: owner.children,
      leases: new PluginExecutionLeaseRegistry(),
      catalog,
      check: () => {}
    })
    const record = (event: SessionChildEvent) =>
      childTasks.record({ projectKey: 'project:a', rootId: 'run-1', event })
    await record({ type: 'open', generation: 1, policy: 'all-settled' })
    await record({
      type: 'attach',
      generation: 1,
      child: {
        id: 'writer',
        parentId: 'run-1',
        workspaceId: WORKTREE,
        writes: true,
        leaseId: null,
        relation: { blocksCompletion: true, cancelWithParent: true, sharesBudget: false }
      },
      attempt: 1,
      opId: CHAT.operationId
    })
    await record({ type: 'dispatch', generation: 1, childId: 'writer', attempt: 1 })
    return {
      goOn: (sessionId: string, operationId: string) =>
        goOn(sessionId, { operationId }, who, { childTasks }),
      cancel: () => record({ type: 'cancel', generation: 1 })
    }
  }

  it('continues the chat of a child until the child is cancelled', async () => {
    const run = await childRun()
    const sessionId = await idle()
    expect(await run.goOn(sessionId, 'repair-1')).toMatchObject({ status: 'continued' })
    await vi.waitFor(() => expect(rig.adapter.dispatch).toHaveBeenCalledTimes(2))
    await turn(sessionId, 'turn-2')
    await run.cancel()

    expect(await run.goOn(sessionId, 'repair-2')).toMatchObject({
      code: 'not_ready',
      reason: 'This child attempt has ended.'
    })
    expect(await sentTexts(sessionId)).toEqual(['Fix it', 'Go on'])
  })

  it('ends the agent again when its child was cancelled while the message was sent', async () => {
    const run = await childRun()
    const sessionId = await idle()
    const { send } = rig.host
    vi.spyOn(rig.host, 'send').mockImplementation(async (...sent) => {
      await run.cancel()
      return send(...sent)
    })

    await expect(run.goOn(sessionId, 'repair-1')).rejects.toThrow('scope_denied')

    expect((await read(sessionId)).agentEnded).toBe(true)
  })

  it('tells a person writing in the chat from the plugin', async () => {
    const sessionId = await idle()
    await goOn(sessionId)
    expect((await read(sessionId)).hasOtherMessages).toBe(false)
    await write(sessionId, 'And this')
    expect((await read(sessionId)).hasOtherMessages).toBe(true)
  })
})
