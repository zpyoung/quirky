import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session-journal-types'
import { agentJournalTurnBody } from '../../shared/agent-session-turn-record'
import { AgentSessionAcquisitionRootExitObservedError } from '../native-chat/agent-session-wire/structured-agent-session-adapter'
import { JsonlRpcPeer, JsonlRpcResponseError } from '../jsonl-rpc/peer'
import { resolveJsonlRpcPeerOptions } from '../jsonl-rpc/peer-limits'
import {
  closePiRpcAdapterFixtures,
  file,
  send,
  sessionId,
  setup
} from './rpc-session-adapter.test-fixture'
import { agentSessionLaunchFolderMissing } from '../runtime/agent-session-launch-directory'

afterEach(closePiRpcAdapterFixtures)

describe('Pi RPC session ownership and delivery', () => {
  it('refuses a floating chat whose folder is gone with the reason the person reads', async () => {
    const h = await setup()
    await h.adapter.closeSession(sessionId)
    h.resolveLaunch.mockRejectedValueOnce(agentSessionLaunchFolderMissing('/gone/floating'))
    await expect(h.adapter.acquire({ ...h.input, fence: 8 })).rejects.toMatchObject({
      name: 'AgentSessionPreSpawnError',
      reason: 'launchFolderMissing'
    })
    expect(h.connections).toHaveLength(1)
  })

  it('does not spawn a start cancelled while resolving its workspace', async () => {
    const h = await setup()
    await h.adapter.closeSession(sessionId)
    const launch = await h.resolveLaunch.mock.results[0]?.value
    const resolving = Promise.withResolvers<NonNullable<typeof launch>>()
    h.resolveLaunch.mockImplementationOnce(() => resolving.promise)
    const controller = new AbortController()
    const started = h.adapter.acquire({ ...h.input, fence: 8, signal: controller.signal })
    await Promise.resolve()
    controller.abort(new Error('Pi closed while starting'))
    await expect(started).rejects.toThrow('closed while starting')
    expect(h.connections).toHaveLength(1)
    await expect(h.adapter.acquire({ ...h.input, fence: 9 })).resolves.toMatchObject({
      process: { pid: 4123 }
    })
    resolving.resolve(launch!)
    await Promise.resolve()
    expect(h.connections).toHaveLength(2)
  })

  it('persists final events after exit while journal writes are blocked', async () => {
    const h = await setup()
    const gate = Promise.withResolvers<void>()
    try {
      const blocked = h.rig.journal.readInOrder(() => {
        expect(
          h.rig.eventSink.tryAppendItem?.(
            { provider: 'legacy', agent: 'pi', sessionId, recordId: 'before' },
            { kind: 'status', tone: 'info', text: 'before' },
            { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
          )
        ).toEqual({ accepted: true })
        return gate.promise
      })
      vi.useFakeTimers()
      h.connection.receive({
        type: 'extension_ui_request',
        id: 'last-dialog',
        method: 'input',
        title: 'Final tail'
      })
      h.connection.exit()
      let completed = false
      const written = h.rig.eventSink.written?.().then((result) => {
        completed = true
        return result
      })
      await vi.advanceTimersByTimeAsync(2_001)
      expect(h.lifecycle).toHaveBeenCalledOnce()
      h.adapter.acknowledgeSessionRelease(sessionId)
      await h.adapter.drainObservedExits()
      expect(completed).toBe(false)
      gate.resolve()
      await blocked
      expect(await written).toEqual({ ok: true })
      expect(
        (await h.rig.rows()).some(
          (row) => row.body.kind === 'question' && row.body.question === 'Final tail'
        )
      ).toBe(true)
    } finally {
      gate.resolve()
      vi.useRealTimers()
    }
  })

  it('lets a new acquisition proceed while the released child drains final stdout', async () => {
    const h = await setup()
    h.connection.deferExit = true
    await h.adapter.closeSession(sessionId)
    h.adapter.acknowledgeSessionRelease(sessionId)
    await expect(h.adapter.acquire({ ...h.input, fence: 8 })).resolves.toMatchObject({
      process: { pid: 4123 }
    })
    let drained = false
    const delivery = h.adapter.drainObservedExits().then(() => {
      drained = true
    })
    await Promise.resolve()
    expect(drained).toBe(false)
    h.connection.exit()
    await delivery
    expect(h.lifecycle).toHaveBeenCalledWith(
      expect.objectContaining({ fence: 7, cause: 'requested-close' })
    )
  })

  it('preserves an unexpected failure cause during forced cleanup', async () => {
    const h = await setup()
    await h.adapter.forceCloseSession(sessionId)
    await h.adapter.drainObservedExits()
    expect(h.lifecycle).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'unexpected-exit', reason: 'Pi event sink failed' })
    )
  })
  it('records the spawned child before the first startup RPC and links the native file', async () => {
    const h = await setup({ effort: 'high', unknown: 'old-value' })
    expect(h.onSpawned).toHaveBeenCalledWith({
      hostId: 'local',
      pid: 4123,
      processStartTimeMs: 12345,
      spawnToken: 'spawn-token'
    })
    expect(h.acquired.process).toEqual(h.onSpawned.mock.calls[0]?.[0])
    expect(h.acquired.link).toBeUndefined()
    expect(h.started.link).toMatchObject({
      handle: { transport: 'jsonl-rpc', agent: 'pi', nativeId: file },
      origin: 'created',
      mintedAtFence: 7
    })
    expect(h.connection.requests).not.toContain('set_thinking_level')
    await vi.waitFor(() => expect(h.connection.requests).toContain('get_commands'))
  })

  it('reports unverified time and recovers it on a verified gain in the same objective', async () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    try {
      const activities: (string | null)[] = []
      const snapshots = [
        {
          objective: 'obj-1',
          reference: 'rev-1',
          outcomes: [{ id: 'check:a', status: 'failed' as const, evidence: 'failed:r1' }]
        },
        {
          objective: 'obj-1',
          reference: 'rev-2',
          outcomes: [{ id: 'check:a', status: 'passed' as const, evidence: 'passed:2000' }],
          scope: {
            verdict: 'in-scope' as const,
            reason: 'within-allowed-paths',
            changedCount: 1,
            outsideCount: 0,
            required: true
          }
        }
      ]
      let snapIndex = 0
      const checkpointSnapshot = vi.fn(async () => {
        const snap = snapshots[Math.min(snapIndex, snapshots.length - 1)]
        snapIndex += 1
        return snap
      })
      const h = await setup(
        {},
        (sink) => ({
          ...sink,
          setActivity: (activity) => {
            activities.push(activity?.text ?? null)
            sink.setActivity?.(activity)
          }
        }),
        {
          progressMode: 'observe',
          progressUnverifiedMs: 60_000,
          verificationPending: async () => false,
          checkpointSnapshot
        }
      )
      const fail = (id: string, command: string) => {
        h.connection.receive({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'bash',
          args: { command }
        })
        h.connection.receive({
          type: 'tool_execution_end',
          toolCallId: id,
          toolName: 'bash',
          isError: true,
          result: { content: [{ type: 'text', text: '2 failing tests' }] }
        })
      }
      await h.adapter.dispatch({
        sessionId,
        fence: 7,
        clientMessageId: 'send-1',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
      })
      h.connection.receive({ type: 'agent_start' })
      h.connection.receive({ type: 'message_end', message: { role: 'user', content: 'hello' } })
      fail('c1', 'make a')
      now += 61_000
      fail('c2', 'make b')
      h.connection.receive({ type: 'agent_settled' })
      await vi.waitFor(() => expect(checkpointSnapshot).toHaveBeenCalled())
      await vi.waitFor(() =>
        expect(activities).toContain(
          'Observation: time or spend is growing without a verified gain. No action taken.'
        )
      )
      expect(activities).not.toContain(
        'Observation: progress recovered (spend-without-gain). No action taken.'
      )
      now += 1_000
      h.connection.receive({ type: 'agent_start' })
      h.connection.receive({ type: 'agent_settled' })
      await vi.waitFor(async () => {
        const rows = await h.rig.rows()
        expect(
          rows.some((row) =>
            JSON.stringify(row.body).includes('progress recovered (spend-without-gain)')
          )
        ).toBe(true)
      })
      expect(checkpointSnapshot.mock.calls.length).toBeGreaterThanOrEqual(2)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('admits a send before Pi confirms it and settles only after journal acceptance', async () => {
    const h = await setup()
    const result = await h.adapter.dispatch({
      sessionId,
      fence: 7,
      clientMessageId: 'send-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
    })
    expect(result).toEqual({ state: 'admitted' })
    expect(h.settled).not.toHaveBeenCalled()
    h.connection.receive({ type: 'agent_start' })
    // The run may be the agent's own until its first user message.
    expect(h.settled).not.toHaveBeenCalled()
    h.connection.receive({ type: 'message_end', message: { role: 'user', content: 'hello' } })
    expect(h.settled).toHaveBeenCalledWith({
      sessionId,
      clientMessageId: 'send-1',
      fence: 7,
      outcome: {
        state: 'accepted',
        providerIdentity: { provider: 'quirky', clientMessageId: 'send-1' }
      }
    })
    expect(h.connection.sent[0]).toMatchObject({ type: 'prompt', message: 'hello' })
  })

  it('holds each send from its handover until it settles, and none whose write failed', async () => {
    const h = await setup()
    const send = (clientMessageId: string) =>
      h.adapter.dispatch({
        sessionId,
        fence: 7,
        clientMessageId,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: clientMessageId }] }
      })
    vi.spyOn(h.connection, 'send').mockRejectedValueOnce(new Error('stdin closed'))
    await expect(send('lost')).resolves.toMatchObject({ state: 'unknown' })
    expect(h.adapter.heldSends(sessionId)).toEqual(new Set())

    await send('first')
    expect(h.adapter.heldSends(sessionId)).toEqual(new Set(['first']))
    h.connection.receive({ type: 'agent_start' })
    h.connection.receive({ type: 'message_end', message: { role: 'user', content: 'first' } })
    await send('steer')
    // The first is accepted; the steer waits behind its running turn.
    expect(h.adapter.heldSends(sessionId)).toEqual(new Set(['steer']))
  })

  it('applies each sent model before effort and before prompting Pi', async () => {
    const h = await setup()
    h.connection.requestOverride = (command) =>
      command === 'set_thinking_level' ? Promise.resolve({}) : undefined
    const result = await h.adapter.dispatch({
      sessionId,
      fence: 7,
      clientMessageId: 'choice-send',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'chosen' }] },
      executionOptions: { model: 'anthropic/model-2', effort: 'low' }
    })
    expect(result).toEqual({ state: 'admitted' })
    expect(h.connection.requests.slice(-2)).toEqual(['set_model', 'set_thinking_level'])
    expect(h.connection.sent).toMatchObject([{ type: 'prompt', message: 'chosen' }])
  })

  it('rejects a known-unsent prompt when an option times out and preserves Stop reason', async () => {
    const h = await setup()
    const timeout = new Error('Pi did not answer set_model')
    h.connection.requestOverride = (command) =>
      command === 'set_model' ? Promise.reject(timeout) : undefined
    const input = {
      sessionId,
      fence: 7,
      clientMessageId: 'unsent',
      body: {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: 'go' }]
      },
      executionOptions: { model: 'anthropic/model-2' }
    }
    await expect(h.adapter.dispatch(input)).rejects.toMatchObject({
      name: 'AgentSessionOptionRejectedError'
    })
    expect(h.connection.sent).toEqual([])
    const controller = new AbortController()
    controller.abort(timeout)
    await expect(h.adapter.dispatch({ ...input, signal: controller.signal })).rejects.toBe(timeout)
  })

  it('re-establishes opening A after an unanswered unary B and ignores B’s late answer', async () => {
    const h = await setup()
    const unanswered = Promise.withResolvers<unknown>()
    const controller = new AbortController()
    h.connection.requestOverride = (command) =>
      command === 'set_model' ? unanswered.promise : undefined
    const pick = h.adapter.setOption({
      sessionId,
      fence: 7,
      key: 'model',
      value: 'anthropic/model-2',
      signal: controller.signal
    })
    await vi.waitFor(() => expect(h.connection.requests).toContain('set_model'))
    controller.abort(new Error('Stop'))
    await expect(pick).rejects.toThrow('Stop')
    h.connection.requestOverride = (command) =>
      command === 'set_thinking_level' ? Promise.resolve({}) : undefined
    await expect(
      h.adapter.dispatch({
        sessionId,
        fence: 7,
        clientMessageId: 'restore',
        executionOptions: { model: 'anthropic/model-1', effort: 'low' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'A again' }] }
      })
    ).resolves.toEqual({ state: 'admitted' })
    expect(h.connection.requests.filter((command) => command === 'set_model')).toHaveLength(2)
    unanswered.resolve({})
    await Promise.resolve()
    expect((await h.adapter.readOptions({ sessionId, fence: 7 })).current.model).toBe(
      'anthropic/model-1'
    )
  })

  it('rejects stale fences and a Stop for a different turn before sending abort', async () => {
    const h = await setup()
    await expect(
      h.adapter.dispatch({
        sessionId,
        fence: 6,
        clientMessageId: 'stale',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'x' }] }
      })
    ).rejects.toThrow('not live under this fence')
    await h.adapter.dispatch({
      sessionId,
      fence: 7,
      clientMessageId: 'send-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'x' }] }
    })
    h.connection.receive({ type: 'agent_start' })
    expect(
      await h.adapter.cancelTurn({
        sessionId,
        fence: 7,
        turnId: 'other',
        resolveLiveTurnId: () => h.rig.assembler.openTurnId
      })
    ).toEqual({ cancelled: false })
    expect(h.connection.requests).not.toContain('abort')
    expect((await h.adapter.cancelTurn({ sessionId, fence: 7 })).cancelled).toBe(true)
    expect(h.connection.requests).toContain('abort')
    expect(await h.adapter.closeSession(sessionId)).toBe(true)
    expect(h.connection.closed).toBe(true)
  })

  it('keeps a pending manual compaction cancellable and reports root/tree proof honestly', async () => {
    const h = await setup()
    const turnId = 'manual-compact'
    const command = {
      clientMessageId: 'compact-1',
      turnId,
      identity: { provider: 'quirky' as const, clientMessageId: 'compact-1' },
      resultIdentity: { provider: 'quirky' as const, clientMessageId: 'compact-result' },
      running: { kind: 'turn' as const, turnId, state: 'running' as const }
    }
    let release: (() => void) | undefined
    h.connection.requestOverride = (name) =>
      name === 'compact'
        ? new Promise<void>((resolve) => {
            release = resolve
          })
        : undefined
    const compact = h.adapter.compact({ sessionId, fence: 7, command })
    expect((await h.adapter.cancelTurn({ sessionId, fence: 7 })).cancelled).toBe(true)
    expect(h.connection.requests).toContain('abort')
    release?.()
    await compact
    h.connection.closeResult = { root: 'exited', tree: 'unverifiable' }
    await expect(h.adapter.closeSession(sessionId)).rejects.toBeInstanceOf(
      AgentSessionAcquisitionRootExitObservedError
    )
  })

  it('ends the host command row under its original identity after a no-op compaction', async () => {
    const h = await setup()
    const command = {
      clientMessageId: 'compact-1',
      turnId: 'manual-compact',
      identity: { provider: 'quirky' as const, clientMessageId: 'compact-turn' },
      resultIdentity: { provider: 'quirky' as const, clientMessageId: 'compact-result' },
      running: { kind: 'turn' as const, turnId: 'manual-compact', state: 'running' as const }
    }
    h.rig.journal.appendItem(command.identity, agentJournalTurnBody(command.running), {
      fence: 1,
      turnScope: { kind: 'thread' }
    })
    h.connection.requestOverride = (name) =>
      name === 'compact'
        ? Promise.reject(new JsonlRpcResponseError(name, 'Nothing to compact (session too small)'))
        : undefined
    expect(await h.adapter.compact({ sessionId, fence: 7, command })).toEqual({
      state: 'accepted',
      providerIdentity: null
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(
      (await h.rig.rows()).find((row) => row.itemId === agentJournalItemKey(command.identity))?.body
    ).toMatchObject({ kind: 'turn', state: 'completed', outcome: 'success' })
    expect(
      (await h.rig.rows()).some((row) => row.body.kind === 'status' && row.body.tone === 'warning')
    ).toBe(true)
  })

  it('answers a live dialog once after commit and does not claim it after dismissal', async () => {
    const h = await setup()
    h.connection.receive({
      type: 'extension_ui_request',
      id: 'input-1',
      method: 'editor',
      title: 'Edit',
      prefill: 'draft'
    })
    const row = (await h.rig.rows()).find((item) => item.body.kind === 'question')
    expect(row?.body).toMatchObject({
      kind: 'question',
      freeTextInput: { allowEmpty: true, initialValue: 'draft' }
    })
    if (!row) {
      throw new Error('dialog row missing')
    }
    let release: (() => void) | undefined
    const commit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    )
    const response = {
      kind: 'answers' as const,
      answers: [{ questionId: 'input-1', optionIds: [], other: '' }]
    }
    const first = h.adapter.answerPrompt({
      sessionId,
      fence: 7,
      itemId: row.itemId,
      kind: 'question',
      response,
      commit
    })
    await expect(
      h.adapter.answerPrompt({
        sessionId,
        fence: 7,
        itemId: row.itemId,
        kind: 'question',
        response,
        commit: vi.fn()
      })
    ).rejects.toThrow('no longer waiting')
    release?.()
    await first
    expect(commit).toHaveBeenCalledTimes(1)
    expect(h.connection.sent).toContainEqual({
      type: 'extension_ui_response',
      id: 'input-1',
      value: ''
    })
    await expect(
      h.adapter.dismissPrompt({
        sessionId,
        fence: 7,
        itemId: row.itemId,
        answer: true,
        commit: vi.fn()
      })
    ).rejects.toThrow('no longer waiting')
  })

  it('releases a failed dialog commit for a later dismissal, with one provider reply', async () => {
    const h = await setup()
    h.connection.receive({
      type: 'extension_ui_request',
      id: 2,
      method: 'confirm',
      title: 'Continue?'
    })
    const row = (await h.rig.rows()).find((item) => item.body.kind === 'approval')
    if (!row) {
      throw new Error('approval row missing')
    }
    await expect(
      h.adapter.answerPrompt({
        sessionId,
        fence: 7,
        itemId: row.itemId,
        kind: 'approval',
        response: { kind: 'option', optionId: 'yes' },
        commit: async () => {
          throw new Error('CAS lost')
        }
      })
    ).rejects.toThrow('CAS lost')
    expect(h.connection.sent).toEqual([])
    let release: (() => void) | undefined
    const dismiss = h.adapter.dismissPrompt({
      sessionId,
      fence: 7,
      itemId: row.itemId,
      answer: true,
      commit: () =>
        new Promise<void>((resolve) => {
          release = resolve
        })
    })
    await expect(
      h.adapter.answerPrompt({
        sessionId,
        fence: 7,
        itemId: row.itemId,
        kind: 'approval',
        response: { kind: 'option', optionId: 'no' },
        commit: vi.fn()
      })
    ).rejects.toThrow('no longer waiting')
    release?.()
    await dismiss
    expect(h.connection.sent).toEqual([{ type: 'extension_ui_response', id: 2, cancelled: true }])
  })

  it('completes a run whose closing records repeat more than one line may hold', async () => {
    const h = await setup()
    await send(h.adapter, 'long-run')
    const stdout = new PassThrough()
    const { handlers } = h.connection
    const peer = new JsonlRpcPeer(stdout, new PassThrough(), handlers, handlers.peer)
    const user = { role: 'user', content: 'hello' }
    const assistant = { role: 'assistant', content: 'done', stopReason: 'stop' }
    const toolResult = {
      role: 'toolResult',
      content: [
        {
          type: 'image',
          data: 'A'.repeat(resolveJsonlRpcPeerOptions().maxLineBytes),
          mimeType: 'image/png'
        }
      ]
    }
    for (const record of [
      { type: 'agent_start' },
      { type: 'message_end', message: user },
      { type: 'message_end', message: assistant },
      { type: 'turn_end', message: assistant, toolResults: [toolResult] },
      { type: 'agent_end', messages: [user, assistant, toolResult], willRetry: false },
      { type: 'agent_settled' }
    ]) {
      stdout.write(`${JSON.stringify(record)}\n`)
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(peer.closed).toBe(false)
    expect(h.connection.closed).toBe(false)
    expect(h.connection.requests).toContain('get_session_stats')
    expect(await h.rig.turns()).toMatchObject([{ state: 'completed', outcome: 'success' }])
  })

  it('reports unexpected child exit once and preserves an unproven root on close', async () => {
    const h = await setup()
    h.connection.exit(new Error('provider died'))
    await h.adapter.drainObservedExits()
    h.connection.exit(new Error('duplicate exit'))
    await h.adapter.drainObservedExits()
    expect(h.lifecycle).toHaveBeenCalledTimes(1)
    expect(h.lifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ended',
        sessionId,
        fence: 7,
        acquisitionGeneration: h.acquired.acquisitionGeneration,
        cause: 'unexpected-exit',
        reason: 'provider died'
      })
    )

    const other = await setup()
    other.connection.closeResult = { root: 'unverifiable', tree: null }
    expect(await other.adapter.closeSession(sessionId)).toBe(false)
  })
})

describe('Pi progress guidance paired pilot', () => {
  it.each(['advise', 'observe'] as const)(
    'carries guidance only in %s when dispatch establishes continuation',
    async (mode) => {
      const h = await setup({}, undefined, {
        progressMode: () => mode,
        verificationPending: async () => false
      })
      const dispatch = (clientMessageId: string, text: string, continuation?: boolean) =>
        h.adapter.dispatch({
          sessionId,
          fence: 7,
          clientMessageId,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [{ type: 'text', text }]
          },
          ...(continuation ? { objectiveContinuation: true } : {})
        })
      const promptMessages = () =>
        h.connection.sent
          .filter((frame) => frame.type === 'prompt')
          .map((frame) => String(frame.message))
      await dispatch('send-1', 'hello')
      h.connection.receive({ type: 'response', command: 'prompt', success: true })
      h.connection.receive({ type: 'agent_start' })
      h.connection.receive({ type: 'message_end', message: { role: 'user', content: 'hello' } })
      for (const id of ['c1', 'c2', 'c3']) {
        h.connection.receive({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'bash',
          args: { command: 'pnpm test' }
        })
        h.connection.receive({
          type: 'tool_execution_end',
          toolCallId: id,
          toolName: 'bash',
          isError: true,
          result: { content: [{ type: 'text', text: '2 failing tests' }] }
        })
      }
      h.connection.receive({ type: 'agent_settled' })
      await vi.waitFor(() => expect(h.connection.requests).toContain('get_state'))
      if (mode === 'advise') {
        await vi.waitFor(() => {
          const texts: string[] = []
          h.rig.sink.journalItems?.()?.visitItems((_itemId, _sequence, body) => {
            if (body.kind === 'status') {
              texts.push(JSON.stringify(body))
            }
          })
          expect(texts.join('\n')).toContain('Progress guidance:')
        })
      }
      await dispatch('send-2', 'continue', true)
      h.connection.receive({ type: 'response', command: 'prompt', success: true })
      if (mode === 'advise') {
        expect(promptMessages().at(-1)).toContain('Progress guidance:')
        expect(promptMessages().at(-1)).toMatch(/continue$/)
      } else {
        expect(promptMessages().at(-1)).toBe('continue')
      }
      await dispatch('send-3', 'again')
      expect(promptMessages().at(-1)).toBe('again')
    }
  )
})

describe('Pi progress revocation over the settings subscription', () => {
  async function guidedChat() {
    let mode: 'advise' | 'observe' | 'off' = 'advise'
    const listeners = new Set<() => void>()
    let unsubscribed = false
    const h = await setup({}, undefined, {
      progressMode: () => mode,
      verificationPending: async () => false,
      onProgressModeChanged: (listener) => {
        listeners.add(listener)
        return () => {
          unsubscribed = true
          listeners.delete(listener)
        }
      }
    })
    const dispatch = (clientMessageId: string, text: string, continuation = false) =>
      h.adapter.dispatch({
        sessionId,
        fence: 7,
        clientMessageId,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
        ...(continuation ? { objectiveContinuation: true } : {})
      })
    const promptMessages = () =>
      h.connection.sent
        .filter((frame) => frame.type === 'prompt')
        .map((frame) => String(frame.message))
    const latestRow = (key: string): Record<string, unknown> | null => {
      const rows: { removed?: boolean; payload: { head: string } }[] = []
      h.rig.sink.journalItems?.()?.visitItems((_itemId, _sequence, body) => {
        if (body.kind === 'agent-data' && body.key === key) {
          rows.push(body)
        }
      })
      const found = rows.at(-1)
      return found && !found.removed
        ? (JSON.parse(found.payload.head) as Record<string, unknown>)
        : null
    }
    const setMode = (next: 'advise' | 'observe' | 'off') => {
      mode = next
      for (const listener of listeners) {
        listener()
      }
    }
    await dispatch('send-1', 'hello')
    h.connection.receive({ type: 'response', command: 'prompt', success: true })
    h.connection.receive({ type: 'agent_start' })
    h.connection.receive({ type: 'message_end', message: { role: 'user', content: 'hello' } })
    for (const id of ['c1', 'c2', 'c3']) {
      h.connection.receive({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: 'bash',
        args: { command: 'pnpm test' }
      })
      h.connection.receive({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: 'bash',
        isError: true,
        result: { content: [{ type: 'text', text: '2 failing tests' }] }
      })
    }
    h.connection.receive({ type: 'agent_settled' })
    await vi.waitFor(() => {
      const texts: string[] = []
      h.rig.sink.journalItems?.()?.visitItems((_itemId, _sequence, body) => {
        if (body.kind === 'status') {
          texts.push(JSON.stringify(body))
        }
      })
      expect(texts.join('\n')).toContain('Progress guidance:')
    })
    await vi.waitFor(() => {
      expect(
        (latestRow('trajectory:summary')?.totals as { failed?: number } | undefined)?.failed
      ).toBe(3)
    })
    return {
      h,
      dispatch,
      promptMessages,
      latestRow,
      setMode,
      listeners,
      isUnsubscribed: () => unsubscribed
    }
  }

  it('keeps reserved guidance when a settings notice does not change the mode', async () => {
    const { h, dispatch, promptMessages, setMode } = await guidedChat()
    setMode('advise')
    await dispatch('send-2', 'continue', true)
    h.connection.receive({ type: 'response', command: 'prompt', success: true })
    expect(promptMessages().at(-1)).toContain('Progress guidance:')
  })

  it('revokes pending guidance and live rows promptly on mode loss, with no revival after closeAll', async () => {
    const g = await guidedChat()
    g.setMode('observe')
    expect(g.latestRow('trajectory:summary')).not.toBeNull()
    g.setMode('advise')
    await g.dispatch('send-2', 'continue', true)
    g.h.connection.receive({ type: 'response', command: 'prompt', success: true })
    expect(g.promptMessages().at(-1)).toBe('continue')
    g.setMode('off')
    await vi.waitFor(() => {
      expect(g.latestRow('trajectory:summary')).toBeNull()
      expect(g.latestRow('trajectory:evidence')).toBeNull()
    })
    g.setMode('observe')
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(g.latestRow('trajectory:summary')).toBeNull()
    await g.h.adapter.closeAll()
    expect(g.isUnsubscribed()).toBe(true)
    expect(g.listeners.size).toBe(0)
    g.setMode('off')
    expect(g.latestRow('trajectory:summary')).toBeNull()
    expect(g.latestRow('trajectory:evidence')).toBeNull()
  })
})

describe('trajectory grant watch lifecycle', () => {
  it('retains the Observe grant unsubscribe and disposes it on closeAll', async () => {
    let listener: ((change: { project: string }) => void) | null = null
    const unsubscribe = vi.fn()
    const h = await setup({}, undefined, {
      onTrajectoryGrantChange: (cb) => {
        listener = cb
        return unsubscribe
      }
    })
    expect(listener).not.toBeNull()
    await h.adapter.closeAll()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
