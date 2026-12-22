import { act } from 'react-test-renderer'
import { expect, vi } from 'vitest'
import type {
  AgentJournalDispatchState,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../src/shared/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../../../src/shared/agent-session-wire'
import { mountHook } from '../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import type { MobileStructuredAgentSessionArgs } from './mobile-structured-agent-session-contract'
import { structuredSendResultFixture } from './structured-agent-send-result.test-fixture'
import { useMobileStructuredAgentSession } from './use-mobile-structured-agent-session'
import {
  SESSION_ID,
  fieldsOf,
  mutationOk,
  snapshotEvent
} from './use-mobile-structured-agent-session-queued.test-fixture'

export function sendResult(dispatchState: AgentJournalDispatchState, reason: string | null = null) {
  return mutationOk(structuredSendResultFixture(dispatchState, reason))
}

/** A tail snapshot; `cursorAt` is the newest journal sequence its window names. */
export function journalSnapshot(
  items: AgentJournalRenderItem[] = [],
  cursorAt = 0,
  submissions: AgentJournalSubmission[] = []
): Extract<AgentSessionSubscribeEvent, { type: 'snapshot' }> {
  const event = snapshotEvent({ submissions })
  if (event.type !== 'snapshot') {
    throw new Error('expected a snapshot')
  }
  event.page.items = items
  if (cursorAt > 0) {
    const at = (sequence: number) => ({ epoch: 'epoch-1', sequence })
    event.page.window = { oldest: at(1), newest: at(cursorAt), nextCursor: at(cursorAt + 1) }
    event.page.liveCursor = at(cursorAt)
  }
  return event
}

type Replies = Record<
  string,
  RpcResponse | ((params: unknown) => RpcResponse | Promise<RpcResponse>)
>

const DEFAULT_REPLIES: Replies = { 'agentSession.options': rpcOk({ models: [], current: {} }) }

/** A host connection for the session hook: scripted replies, a captured stream, request readers. */
export function structuredSessionHost(defaults: Replies = {}) {
  const streams = new Map<string, (value: unknown) => void>()
  const unsubscribe = vi.fn()
  const onSendError = vi.fn()
  const client = rpcTestClient(() => rpcOk({}))
  client.subscribe.mockImplementation((method, _params, onData) => {
    streams.set(method, onData)
    return unsubscribe
  })

  const reply = (replies: Replies = {}) => {
    const table = { ...DEFAULT_REPLIES, ...defaults, ...replies }
    client.sendRequest.mockImplementation(async (method, params) => {
      const answer = table[method] ?? rpcOk({})
      return typeof answer === 'function' ? answer(params) : answer
    })
  }
  reply()

  const emitOn = (method: string, event: unknown) => act(() => streams.get(method)?.(event))
  const emit = (event: unknown) => emitOn('agentSession.subscribe', event)
  const calls = (method: string) =>
    client.sendRequest.mock.calls.filter(([called]) => called === method)

  /** Mounts the hook, waits for its stream, and delivers `first` on it. */
  async function mount(
    overrides: Partial<MobileStructuredAgentSessionArgs> = {},
    first?: AgentSessionSubscribeEvent
  ) {
    streams.clear()
    const args: MobileStructuredAgentSessionArgs = {
      client,
      sessionId: SESSION_ID,
      sourceIdentity: 'host-a\0workspace-a',
      enabled: true,
      connected: true,
      agent: 'codex',
      hostSupport: null,
      onSendError,
      ...overrides
    }
    const hook = mountHook(useMobileStructuredAgentSession, args)
    await vi.waitFor(() => expect(streams.has('agentSession.subscribe')).toBe(true))
    if (first) {
      emit(first)
    }
    return {
      get current() {
        return hook.current
      },
      update: (next: Partial<MobileStructuredAgentSessionArgs>) =>
        hook.rerenderAsync({ ...args, ...next }),
      unmount: hook.unmount
    }
  }

  return {
    client,
    sendRequest: client.sendRequest,
    subscribe: client.subscribe,
    unsubscribe,
    onSendError,
    reply,
    emit,
    emitOn,
    calls,
    mount,
    /** Params of the `index`th `method` request, and its envelope. */
    request: (method: string, index = 0) => {
      const params = fieldsOf(calls(method)[index]?.[1])
      return { params, envelope: fieldsOf(params.envelope) }
    },
    operationIds: (method: string) =>
      calls(method).map(([, params]) =>
        String(fieldsOf(fieldsOf(params).envelope).clientOperationId)
      )
  }
}
