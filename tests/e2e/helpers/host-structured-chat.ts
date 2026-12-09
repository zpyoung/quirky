import { randomUUID } from 'node:crypto'
import { expect, type Page } from '@stablyai/playwright-test'
import { createStructuredAgentSessionId } from '../../../src/shared/structured-agent-session-create'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionCreateFingerprint
} from '../../../src/shared/structured-agent-session-mutation'

/** Creates a chat on the execution host, like the CLI or a paired phone. */
export async function createChatOnHost(
  page: Page,
  worktreeId: string,
  agent: 'claude' | 'codex'
): Promise<string> {
  const sessionId = createStructuredAgentSessionId(agent, randomUUID)
  const worktree = `id:${worktreeId}`
  const params = {
    envelope: {
      sessionId,
      clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
      expectedRuntimeFence: null,
      payloadFingerprint: structuredAgentSessionCreateFingerprint({ sessionId, worktree, agent })
    },
    worktree,
    agent
  }
  const reply = await page.evaluate(
    (p) => window.api.runtime.call({ method: 'agentSession.create', params: p }),
    params
  )
  expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true })
  return sessionId
}
