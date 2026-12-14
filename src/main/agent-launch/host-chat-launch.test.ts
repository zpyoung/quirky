import { describe, expect, it, vi } from 'vitest'
import { evaluateAgentSessionOperation } from '../../shared/agent-session-operation-ledger'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { launchStructuredHostChat, resumeHostChat } from './host-chat-launch'

const prepared = vi.hoisted(() => {
  const envelopes: { clientOperationId: string }[] = []
  return { envelopes }
})

vi.mock('../runtime/rpc/methods/structured-agent-session-create', () => ({
  structuredAgentSessionCreateIntentFingerprint: () => 'fingerprint',
  commitStructuredAgentSessionCreate: vi.fn(),
  prepareStructuredAgentSessionCreateForWorktree: (args: {
    envelope: { clientOperationId: string }
  }) => {
    prepared.envelopes.push(args.envelope)
    return { refusal: { message: 'stopped after the envelope was read' } }
  }
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: neither launch reaches the runtime before the mocked prepare refuses.
const runtime = {} as unknown as QuirkyRuntimeService
const workspaceKey = folderWorkspaceKey('avatar-home')

describe('host chats Quirky starts on its own behalf', () => {
  it('create under an operation id the session store admits, for a new chat and a resumed one', async () => {
    await expect(
      launchStructuredHostChat(runtime, {
        agent: 'mercury-supervisor',
        workspaceKey,
        sessionId: 'mercury-supervisor_one',
        prompt: ''
      })
    ).rejects.toThrow('stopped after the envelope was read')
    await expect(
      resumeHostChat(runtime, {
        agent: 'claude',
        workspaceKey,
        sessionId: 'claude_two',
        providerSessionId: 'provider-two',
        model: null
      })
    ).rejects.toThrow('stopped after the envelope was read')

    expect(prepared.envelopes).toHaveLength(2)
    // the session store's own admission rule, which refused a bare UUID before founding the chat
    for (const { clientOperationId } of prepared.envelopes) {
      expect(
        evaluateAgentSessionOperation({
          rows: new Map(),
          callerKey: 'trusted-local:runtime',
          operationId: clientOperationId,
          fingerprint: 'fingerprint',
          now: Date.now()
        })
      ).toMatchObject({ decision: 'admit' })
    }
  })
})
