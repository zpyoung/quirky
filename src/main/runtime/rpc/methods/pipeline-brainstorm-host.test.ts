import { expect, it, vi } from 'vitest'
import { parseBrainstormEventTurn } from '../../../../shared/agent-session-brainstorm/brainstorm-events'
import { preparePipelineBrainstorm } from '../../../fork-workstreams/pipeline-brainstorm-launch'
import {
  HOST_TEST_NOW,
  hostTestAttachParams
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { WORKTREE, directory, host, runtime } from './structured-chat-tab-table.test-fixture'

it('starts a read-only brainstorm with its start event as the first accepted turn', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(HOST_TEST_NOW)
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope }) => ({
      ...hostTestAttachParams(null, {
        envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' }
      }),
      accountHome: { variable: 'CODEX_HOME', path: directory },
      providerHandle: undefined
    })
  )
  host.deps.resolveWorkspacePath = async () => directory
  const idea = 'Clarify what the checkout tax report should show'
  const dispatch = vi.spyOn(host.deps.adapter, 'dispatch').mockResolvedValue({
    state: 'accepted',
    providerIdentity: {
      provider: 'codex',
      threadId: '00000000-0000-4000-8000-000000000001',
      turnId: 'first-provider-turn',
      ordinal: 0
    }
  })
  const { sessionId, start } = await preparePipelineBrainstorm(runtime, {
    agent: 'codex',
    worktree: WORKTREE,
    title: 'Checkout tax · Brainstorm',
    idea,
    instructions: 'Ask about mobile.',
    model: null,
    effort: null
  })
  await start()
  await vi.waitFor(async () => {
    const snapshot = await host.journalSnapshot(sessionId)
    expect(snapshot.submissions).toMatchObject([{ dispatchState: 'accepted' }])
  })
  await host.brainstorms.idle()

  const { items } = await host.journalSnapshot(sessionId)
  expect(items.find(({ body }) => body.kind === 'brainstorm-state')?.body).toMatchObject({
    stage: 'context',
    title: idea,
    readOnly: true
  })
  const userMessages = items.flatMap(({ body }) =>
    body.kind === 'message' && body.role === 'user'
      ? body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      : []
  )
  expect(userMessages).toHaveLength(1)
  expect(parseBrainstormEventTurn(userMessages[0] ?? '')).toMatchObject({
    kind: 'brainstorm-start',
    payload: { idea, instructions: 'Ask about mobile.' }
  })
  expect(dispatch.mock.calls.map(([input]) => input.sessionId)).toEqual([sessionId])
})
