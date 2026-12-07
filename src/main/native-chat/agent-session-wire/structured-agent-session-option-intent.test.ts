import { describe, expect, it, vi } from 'vitest'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-chat-permission-mode'
import type { AgentSessionPeerOf } from '../../../shared/consult/consult-peer-record'
import { agentSessionRecordFixture } from '../agent-session-record-test-fixture'
import { claudeAndCodexAgents } from './structured-agent-session-adapter-router-test-support'
import { recordStructuredAgentSessionOptionIntent } from './structured-agent-session-option-intent'

const SESSION = 'peer-session'

const PEER_OF: AgentSessionPeerOf = {
  leadSessionId: 'lead-session',
  peerKey: 'saved:neon',
  peer: {
    name: 'neon',
    agent: 'claude',
    model: 'opus',
    effort: null,
    color: 'peer-1',
    harnessVersion: null
  },
  lastContextItemId: null,
  retiredAt: null
}

function pickPermissionMode(peerOf: AgentSessionPeerOf | undefined) {
  const record = agentSessionRecordFixture({
    sessionId: SESSION,
    ...(peerOf ? { peerOf } : {})
  })
  const store = {
    getRecord: () => record,
    replaceSessionOptions: vi.fn(async () => record),
    reviseSessionOptions: vi.fn()
  }
  const ctx = { sessionId: SESSION, fence: 1, publish: vi.fn(), now: () => 0 }
  const outcome = recordStructuredAgentSessionOptionIntent(
    {
      store,
      agents: claudeAndCodexAgents(),
      modelCatalog: { read: async () => ({ origin: 'probe', models: [], fetchedAt: 1 }) }
    },
    ctx,
    { key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID, value: 'full-access' }
  )
  return { outcome, store, ctx }
}

describe('permission mode pick on a consult peer', () => {
  it.each([
    ['live', PEER_OF],
    ['retired', { ...PEER_OF, retiredAt: 5 }]
  ])('refuses it on a %s peer and records nothing', async (_state, peerOf) => {
    const { outcome, store, ctx } = pickPermissionMode(peerOf)

    await expect(outcome).resolves.toMatchObject({
      ok: false,
      refusal: { message: 'A consulted peer is always read-only' }
    })
    expect(store.replaceSessionOptions).not.toHaveBeenCalled()
    expect(ctx.publish).not.toHaveBeenCalled()
  })

  // the same pick is one Claude takes, so the refusal above is the peer rule, not the mode
  it('records it on a chat that is not a peer', async () => {
    const { outcome, store, ctx } = pickPermissionMode(undefined)

    await expect(outcome).resolves.toMatchObject({ ok: true })
    expect(store.replaceSessionOptions).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION, permissionMode: 'full-access' })
    )
    expect(ctx.publish).toHaveBeenCalledOnce()
  })
})
