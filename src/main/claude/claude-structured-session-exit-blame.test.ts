// After a Claude start lands, only the child's own exit says Claude stopped; a fault on Quirky's
// side that makes Quirky close the child is Quirky's.

import { describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/structured-agent-session-event-sink'
import type { ClaudeStructuredSessionEvent } from './claude-structured-session-adapter'
import {
  adapterFor,
  fakeClaude,
  identityFor,
  PROVIDER_SESSION_ID
} from './claude-structured-session-test-support'

async function startedClaude(sink: StructuredAgentSessionEventSink) {
  const claude = fakeClaude()
  const events: ClaudeStructuredSessionEvent[] = []
  const adapter = adapterFor(claude, {}, events)
  await adapter.acquire({ identity: identityFor(), fence: 7, spawnToken: 'spawn-9', events: sink })
  const ended = async () => {
    await vi.waitFor(() => expect(events.some((event) => event.type === 'ended')).toBe(true))
    return events.find((event) => event.type === 'ended')
  }
  return { connection: claude.connections[0], ended }
}

describe('what a started Claude session says ended it', () => {
  it('says Claude stopped when the child exits on its own', async () => {
    const { connection, ended } = await startedClaude({
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {}
    })

    connection.handlers.onExit?.(new Error('claude stream-json exited (code 1): killed'))

    expect(await ended()).toMatchObject({
      cause: 'unexpected-exit',
      failure: { kind: 'providerExited' }
    })
  })

  it('blames Quirky when a journal fault makes Quirky close the child', async () => {
    const { connection, ended } = await startedClaude({
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      tryAppendResolvedItemAndPublish: () => ({ accepted: false, reason: 'failed' })
    })

    connection.handlers.onMessage?.({
      type: 'system',
      subtype: 'task_notification',
      session_id: PROVIDER_SESSION_ID,
      task_id: 'task-1',
      status: 'failed',
      summary: 'failed'
    })

    expect(await ended()).toMatchObject({
      reason: 'claude background task journal sink failed',
      cause: 'unexpected-exit',
      failure: { kind: 'hostFault' }
    })
    expect(connection.closeCount).toBeGreaterThanOrEqual(1)
  })

  // Frame order measured on Claude Code 2.1.358: after the reset, init and the rest name a new session.
  it('ends the chat when Claude resets its conversation and moves to a new session', async () => {
    const { connection, ended } = await startedClaude({
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {}
    })
    const movedTo = 'e3ff861a-3c0e-4f0b-9c39-5a4f0f1f6b11'

    connection.handlers.onMessage?.({
      type: 'conversation_reset',
      session_id: PROVIDER_SESSION_ID,
      new_conversation_id: '138c17cc-6def-4141-9c8c-0fb507ba4fa8',
      uuid: 'reset-uuid'
    })
    expect(connection.closeCount).toBe(0)
    for (const frame of [
      { type: 'system', subtype: 'init', uuid: 'moved-init', model: 'claude-sonnet-5' },
      { type: 'result', subtype: 'success', uuid: 'moved-result', result: '' },
      { type: 'system', subtype: 'session_state_changed', uuid: 'moved-idle', state: 'idle' }
    ]) {
      connection.handlers.onMessage?.({ ...frame, session_id: movedTo })
    }

    expect(await ended()).toMatchObject({
      reason: 'claude moved to a new session after resetting its conversation',
      cause: 'unexpected-exit',
      failure: { kind: 'hostFault' }
    })
    expect(connection.closeCount).toBe(1)
  })
})
