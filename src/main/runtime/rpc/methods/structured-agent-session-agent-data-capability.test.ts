import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY } from '../../../../shared/agent-session-agent-data'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/electron-remote-runtime-client-capabilities'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../../ipc/desktop-renderer-runtime-capabilities'
import {
  call,
  clearStructuredHostStub,
  hostCalls,
  installStructuredHostStub,
  openStream,
  SESSION,
  STRUCTURED_CLIENT
} from './structured-agent-session-rpc.test-fixture'

const READER = {
  clientKind: 'mobile' as const,
  clientCapabilities: [
    STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY,
    AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY
  ]
}

const VALUES = [
  {
    key: 'status:todo',
    format: 'text',
    payload: { head: '1 of 5', byteLength: 6, digest: 'd', truncated: false },
    updatedAt: 1
  }
]

beforeEach(installStructuredHostStub)
afterEach(clearStructuredHostStub)

async function historyPage(client: Parameters<typeof call>[2]) {
  hostCalls.history!.mockResolvedValue({ ok: true, page: { items: [], agentData: VALUES } })
  const response = await call(
    'agentSession.history',
    { sessionId: SESSION, direction: 'tail' },
    client
  )
  expect(response.ok).toBe(true)
  return response.ok ? response.result : null
}

describe('agent data audience', () => {
  it('sends the values on a history page only to a client that reads them', async () => {
    expect(await historyPage(READER)).toMatchObject({ page: { agentData: VALUES } })
    expect(await historyPage(STRUCTURED_CLIENT)).not.toHaveProperty('page.agentData')
  })

  it('asks the host for them on a subscription only for a client that reads them', async () => {
    await openStream('agentSession.subscribe', { sessionId: SESSION }, READER)
    expect(hostCalls.subscribe).toHaveBeenLastCalledWith(
      expect.objectContaining({ readsAgentData: true })
    )
    await openStream('agentSession.subscribe', { sessionId: SESSION }, STRUCTURED_CLIENT)
    expect(hostCalls.subscribe).toHaveBeenLastCalledWith(
      expect.objectContaining({ readsAgentData: false })
    )
  })

  it('is advertised by both desktop client lists', () => {
    for (const list of [
      DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    ]) {
      expect(list).toContain(AGENT_SESSION_AGENT_DATA_CLIENT_CAPABILITY)
    }
  })
})
