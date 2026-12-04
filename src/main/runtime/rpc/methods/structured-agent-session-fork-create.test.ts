import '../unused-default-rpc-methods.test-fixture'
// The fork's own create, run for real against a host, its record store and operation ledger: the
// other fork suites stub `create`, so nothing there would notice an envelope the host refuses.

import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  REST_TEST_SESSION as SESSION,
  type RestTestRig
} from '../../../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcResponse } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { STRUCTURED_AGENT_SESSION_FORK_METHODS } from './structured-agent-session-fork'

const CLIENT = {
  clientId: 'device-1',
  clientKind: 'runtime' as const,
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}

let rig: RestTestRig
let publishTab: ReturnType<typeof vi.fn>

// The host test data dates its ids at HOST_TEST_NOW, weeks ahead of the real clock the fork's own
// id is minted from; the ledger refuses ids dated past its skew, so every id here is dated now.
const operationIdNow = () => createStructuredAgentSessionOperationId(randomUUID)

/** The runtime surface a create reaches past the host: intent resolution and tab publication. */
function runtimeStub(): QuirkyRuntimeService {
  publishTab = vi.fn(async () => undefined)
  const runtime = {
    resolveStructuredAgentSessionCreateIntent: async (params: {
      envelope: unknown
      agent: string
    }) => ({
      envelope: params.envelope,
      location: HOST_TEST_LOCATION,
      provider: params.agent,
      agent: params.agent,
      accountHome: { variable: 'CODEX_HOME', path: '/home/dev/.codex' },
      options: {},
      runtimeKind: 'native'
    }),
    resolveStructuredAgentSessionLocalWorkspacePath: async () => null,
    publishStructuredAgentSessionTab: publishTab
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fork's create reads only the three runtime methods above.
  return runtime as unknown as QuirkyRuntimeService
}

async function fork(): Promise<RpcResponse | undefined> {
  const replies: RpcResponse[] = []
  const dispatcher = new RpcDispatcher({
    runtime: runtimeStub(),
    methods: STRUCTURED_AGENT_SESSION_FORK_METHODS
  })
  await dispatcher.dispatchStreaming(
    {
      id: 'request-1',
      authToken: 'token',
      method: 'agentSession.fork',
      params: {
        envelope: {
          sessionId: SESSION,
          clientOperationId: operationIdNow(),
          expectedRuntimeFence: null,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.fork',
            sessionId: SESSION,
            fields: {}
          })
        }
      }
    },
    (raw) => replies.push(JSON.parse(raw)),
    CLIENT
  )
  return replies[0]
}

beforeEach(async () => {
  rig = await createRestTestRig({ idleSweep: { intervalMs: 3_600_000 } })
  rig.clock.now = Date.now()
  setStructuredAgentSessionHost(rig.host)
})

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig.dispose()
})

describe('agentSession.fork through the real create', () => {
  it('creates a chat the host records and lists a tab for', async () => {
    const attached = await rig.host.attach(
      REST_TEST_CALLER,
      hostTestAttachParams(null, {
        envelope: {
          sessionId: SESSION,
          clientOperationId: operationIdNow(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        }
      })
    )
    expect(attached).toMatchObject({ ok: true })

    const reply = await fork()

    expect(reply).toMatchObject({ ok: true, result: { ok: true } })
    const result = reply?.ok && 'result' in reply ? reply.result : null
    const sessionId =
      result && typeof result === 'object' && 'sessionId' in result ? result.sessionId : null
    expect(typeof sessionId).toBe('string')
    expect(rig.store.getRecord(String(sessionId))).toMatchObject({ provider: 'codex' })
    expect(publishTab).toHaveBeenCalledWith(expect.objectContaining({ sessionId }))
  })
})
