import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks
} from '../../orchestration/workstream-worker-hooks'
import type { RpcContext } from '../core'
import type { RpcCallerIdentity } from '../rpc-caller-identity'
import { sendStructuredAgentSessionForClient } from './structured-agent-session-send-compatibility'

const host = vi.hoisted(() => ({ send: vi.fn() }))

vi.mock('./structured-agent-session-gate', () => ({
  requireStructuredSessionHost: () => host,
  structuredCallerFor: () => ({ callerKey: 'test' })
}))

function sendParams(): Parameters<typeof sendStructuredAgentSessionForClient>[0] {
  const params = {
    envelope: { sessionId: 'session_orch' },
    body: { blocks: [{ type: 'text', text: 'hold the release' }] }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed host reads only the envelope session id and body blocks.
  return params as never
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the send path reads only the transport fields set here.
const contextOf = (fields: object): RpcContext => ({ runtime: {}, ...fields }) as never

describe('structured send step-in observer', () => {
  const previousHooks = getWorkstreamWorkerHooks()
  const onClientChatSend = vi.fn()

  beforeEach(() => {
    host.send.mockResolvedValue({ ok: true, replayed: false, value: {} })
    setWorkstreamWorkerHooks({ ...previousHooks, onClientChatSend })
  })

  afterEach(() => {
    setWorkstreamWorkerHooks(previousHooks)
    onClientChatSend.mockReset()
    host.send.mockReset()
  })

  const person: [string, object][] = [
    ['the desktop app', { caller: { kind: 'desktop' } }],
    [
      'a paired phone',
      { caller: { kind: 'paired-device', deviceId: 'phone' }, clientKind: 'mobile' }
    ]
  ]

  it.each(person)('reports a send from %s as the user stepping in', async (_name, fields) => {
    await sendStructuredAgentSessionForClient(sendParams(), contextOf(fields))

    expect(onClientChatSend).toHaveBeenCalledWith({
      sessionId: 'session_orch',
      text: 'hold the release'
    })
  })

  const notPerson: [string, object][] = [
    ['a terminal agent over the local CLI', { caller: { kind: 'local-cli' } }],
    ['a caller the transport could not name', {}],
    [
      'a paired CLI on the runtime scope',
      { caller: { kind: 'paired-device', deviceId: 'cli' }, clientKind: 'runtime' }
    ],
    [
      'a structured agent session',
      {
        caller: { kind: 'local-cli' },
        orchestrationCaller: {
          address: 'quirky_session_id:session_agent',
          terminalHandle: null,
          paneKey: null,
          quirkySessionId: 'session_agent',
          sessionId: 'session_agent',
          workspaceId: 'fw-1'
        }
      }
    ]
  ]

  it.each(notPerson)('does not report a send from %s', async (_name, fields) => {
    await sendStructuredAgentSessionForClient(sendParams(), contextOf(fields))

    expect(host.send).toHaveBeenCalledTimes(1)
    expect(onClientChatSend).not.toHaveBeenCalled()
  })

  it('does not report a replayed send, even from the desktop app', async () => {
    host.send.mockResolvedValue({ ok: true, replayed: true, value: {} })
    const caller: RpcCallerIdentity = { kind: 'desktop' }

    await sendStructuredAgentSessionForClient(sendParams(), contextOf({ caller }))

    expect(onClientChatSend).not.toHaveBeenCalled()
  })
})
