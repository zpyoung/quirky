import { describe, expect, it, vi } from 'vitest'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-chat-permission-mode'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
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

function pickPermissionMode(held: Pick<AgentSessionRecord, 'peerOf' | 'launchBounds'>) {
  const record = agentSessionRecordFixture({
    sessionId: SESSION,
    ...held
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

describe('permission mode pick on a chat held to reading', () => {
  it.each([
    ['live peer', { peerOf: PEER_OF }, 'A consulted peer is always read-only', 'optionRejected'],
    [
      'retired peer',
      { peerOf: { ...PEER_OF, retiredAt: 5 } },
      'A consulted peer is always read-only',
      'optionRejected'
    ],
    [
      'read-only chat',
      { launchBounds: { v: 1, isIsolated: true, access: 'read-only' } },
      'This chat is always read-only',
      'limitedChat'
    ]
  ] as const)('refuses it on a %s and records nothing', async (_state, held, message, reason) => {
    const { outcome, store, ctx } = pickPermissionMode(held)

    await expect(outcome).resolves.toMatchObject({
      ok: false,
      refusal: { message, details: { reason } }
    })
    expect(store.replaceSessionOptions).not.toHaveBeenCalled()
    expect(ctx.publish).not.toHaveBeenCalled()
  })

  // the same pick is one Claude takes, so the refusal above is the read-only rule, not the mode
  it('records it on an isolated chat that may write', async () => {
    const { outcome, store, ctx } = pickPermissionMode({ launchBounds: { v: 1, isIsolated: true } })

    await expect(outcome).resolves.toMatchObject({ ok: true })
    expect(store.replaceSessionOptions).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: SESSION, permissionMode: 'full-access' })
    )
    expect(ctx.publish).toHaveBeenCalledOnce()
  })
})
