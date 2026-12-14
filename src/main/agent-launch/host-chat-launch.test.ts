import { describe, expect, it, vi } from 'vitest'
import { parseAgentSessionOperationTimestamp } from '../../shared/agent-session-host-authority'
import { folderWorkspaceKey } from '../../shared/workspace-scope'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { launchStructuredHostChat, resumeHostChat } from './host-chat-launch'

const prepared = vi.hoisted(() => ({ envelopes: [] as { clientOperationId: string }[] }))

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

// SAFETY: neither launch reaches the runtime before the mocked prepare refuses.
const runtime = {} as QuirkyRuntimeService
const workspaceKey = folderWorkspaceKey('avatar-home')

describe('host chats Quirky starts on its own behalf', () => {
  it('create under an operation id the session store admits, for a new chat and a resumed one', async () => {
    const before = Date.now()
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
    for (const { clientOperationId } of prepared.envelopes) {
      expect(parseAgentSessionOperationTimestamp(clientOperationId)).toBeGreaterThanOrEqual(before)
    }
  })
})
