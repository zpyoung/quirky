import './unused-default-rpc-methods.test-fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SEND_WAIT_METHODS } from './methods/agent-send-wait'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-registry'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES } from '../../../shared/orchestration-session-caller-codes'
import { ADDRESS_X, SESSION_X, sessionRecord } from './orchestration-session-caller-test-fixture'
import { AGENT_PROMPT_TEST_WORKTREE_PATH } from '../agent-prompt-submission-runtime-test-fixture'
import { makeStore } from '../runtime-rpc-worktree-store-fixtures'
import { QuirkyRuntimeService } from '../quirky-runtime'
import { OrchestrationDb } from '../orchestration/db'
import { RpcDispatcher } from './dispatcher'
import type { RpcRequest } from './core'

const REQUEST = 'c3571ed1-ab49-4fa0-ad62-bd74da73a2cd'
const PTY = 'pty-test-agent'
const INCARNATION = '5b46679a-8b3a-4d0e-8ffd-1a936b3f2330'

vi.mock('../../git/worktree', () => ({
  listWorktrees: vi.fn().mockResolvedValue([
    {
      path: '/tmp/worktree-a',
      head: 'abc',
      branch: 'prompt',
      isBare: false,
      isMainWorktree: false
    }
  ]),
  listWorktreesStrict: vi.fn().mockResolvedValue([
    {
      path: '/tmp/worktree-a',
      head: 'abc',
      branch: 'prompt',
      isBare: false,
      isMainWorktree: false
    }
  ])
}))

async function setup() {
  // SAFETY: makeStore supplies the worktree storage reads exercised by the existing terminal fixture.
  const runtime = new QuirkyRuntimeService(makeStore() as never)
  const db = new OrchestrationDb(':memory:')
  runtime.setOrchestrationDb(db)
  const write = vi.fn(() => true)
  runtime.setPtyController({
    spawn: async () => ({ id: PTY, incarnationId: INCARNATION }),
    write,
    kill: () => true,
    getForegroundProcess: async () => 'codex'
  })
  vi.spyOn(runtime, 'readLaunchedAgentForeground').mockResolvedValue('agent')
  const terminal = await runtime.createTerminal(`path:${AGENT_PROMPT_TEST_WORKTREE_PATH}`, {
    launchAgent: 'codex',
    launchConfig: { agentCommand: 'codex', agentArgs: '', agentEnv: {} }
  })
  const row = (
    await runtime.listTerminals(undefined, undefined, { includeVisualLayouts: false })
  ).terminals.find((entry) => entry.handle === terminal.handle)
  if (!row?.quirkySessionId) {
    throw new Error('The terminal listing did not issue an agent session address')
  }
  return {
    runtime,
    db,
    write,
    row,
    dispatcher: new RpcDispatcher({ runtime, methods: AGENT_SEND_WAIT_METHODS })
  }
}

function request(method: string, params: unknown): RpcRequest {
  return {
    id: 'rpc',
    authToken: 'test',
    method,
    params,
    ...(method === 'agent.send' ? { orchestrationRequestId: REQUEST } : {})
  }
}

afterEach(() => vi.useRealTimers())

describe('session-addressed terminal agent receipts', () => {
  it('replays without writing, prevents waiting against another caller, and fences a replaced PTY', async () => {
    const { runtime, db, write, row, dispatcher } = await setup()
    try {
      const params = { id: `quirky_session_id:${row.quirkySessionId}`, text: 'say hello' }
      // Receipt-only retries do not create an admission, even if the target is live.
      await expect(
        dispatcher.dispatch(request('agent.send', { ...params, replayOnly: true }))
      ).resolves.toMatchObject({ ok: false, error: { code: 'receipt_unavailable' } })
      await expect(
        dispatcher.dispatch(request('agent.send', { ...params, now: true }))
      ).resolves.toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
      expect(write).not.toHaveBeenCalled()

      vi.useFakeTimers()
      const send = dispatcher.dispatch(request('agent.send', params))
      await vi.runAllTimersAsync()
      await expect(send).resolves.toMatchObject({
        ok: true,
        result: { status: 'accepted', receipt: { kind: 'terminal', requestId: REQUEST } }
      })
      expect(write.mock.calls.flat()).toEqual(
        expect.arrayContaining([PTY, expect.stringContaining('say hello'), '\r'])
      )
      const writes = write.mock.calls.length
      await expect(
        dispatcher.dispatch(request('agent.send', { ...params, replayOnly: true }))
      ).resolves.toMatchObject({ ok: true, result: { mutation: { replayed: true } } })
      await expect(
        dispatcher.dispatch(
          request('agent.send', { ...params, text: 'different', replayOnly: true })
        )
      ).resolves.toMatchObject({ ok: false, error: { code: 'request_mismatch' } })
      expect(write).toHaveBeenCalledTimes(writes)

      const wait = request('agent.wait', { requestId: REQUEST, timeoutMs: 1 })
      await expect(
        dispatcher.dispatch(wait, { authenticatedCallerFingerprint: 'different-caller' })
      ).resolves.toMatchObject({
        ok: true,
        result: { status: 'unproven', reason: 'receipt_unavailable' }
      })
      const idle = vi.spyOn(runtime, 'waitForTerminal')
      const waiting = dispatcher.dispatch(wait)
      await vi.runAllTimersAsync()
      await expect(waiting).resolves.toMatchObject({
        ok: true,
        result: { status: 'timed_out', stage: 'submitted' }
      })
      expect(idle).not.toHaveBeenCalled()

      const binding = vi.spyOn(runtime, 'getTerminalPromptRequestBinding')
      binding.mockReturnValue({ ptyId: PTY, processIncarnation: 'replacement', generation: 100 })
      await expect(dispatcher.dispatch(wait)).resolves.toMatchObject({
        ok: true,
        result: { status: 'fenced', reason: 'process_replaced' }
      })
      expect(idle).not.toHaveBeenCalled()
    } finally {
      db.close()
    }
  })
})

it('refuses self-sends and invalid sender claims, and queues another agent’s message with its source', async () => {
  vi.useFakeTimers({ now: HOST_TEST_NOW, toFake: ['Date'] })
  const rig = await createQueuedMessageTestRig()
  setStructuredAgentSessionHost(rig.host)
  const runtime = new QuirkyRuntimeService()
  const db = new OrchestrationDb(':memory:')
  runtime.setOrchestrationDb(db)
  vi.spyOn(runtime, 'openAgentSessionRecordStore').mockResolvedValue(rig.store)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  const getRecord = rig.store.getRecord
  const sender = sessionRecord(SESSION_X)
  vi.spyOn(rig.store, 'getRecord').mockImplementation((id) =>
    id === SESSION_X ? sender : getRecord(id)
  )
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_SEND_WAIT_METHODS })
  const send = (agentSessionId: string) =>
    dispatcher.dispatch({
      ...request('agent.send', { id: HOST_TEST_SESSION, text: 'inspect the review' }),
      orchestrationCompatibilityEvidence: { agentSessionId }
    })

  try {
    await rig.workingSend()
    await expect(send('not a session ID')).resolves.toMatchObject({
      ok: false,
      error: { code: ORCHESTRATION_SESSION_CALLER_ERROR_CODES.unknown }
    })
    await expect(send(HOST_TEST_SESSION)).resolves.toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', message: expect.stringContaining('its own session') }
    })
    expect(await rig.drafts()).toEqual([])
    await expect(send(SESSION_X)).resolves.toMatchObject({
      ok: true,
      result: { status: 'accepted', receipt: { kind: 'chat', delivery: 'admitted_queued' } }
    })
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history).toMatchObject({
      ok: true,
      page: {
        queuedMessages: [
          {
            body: {
              blocks: [{ type: 'text', text: expect.stringContaining(ADDRESS_X) }],
              from: { kind: 'agent', senders: [{ party: { quirkySessionId: SESSION_X } }] }
            }
          }
        ]
      }
    })
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    await rig.dispose()
  }
})
