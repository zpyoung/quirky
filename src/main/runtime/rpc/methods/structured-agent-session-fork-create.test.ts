import '../unused-default-rpc-methods.test-fixture'
// The fork's own create, run for real against a host, its record store and operation ledger: the
// other fork suites stub `create`, so nothing there would notice an envelope the host refuses.

import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session-mutation-envelope'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../shared/protocol-version'
import { createStructuredAgentSessionOperationId } from '../../../../shared/structured-agent-session-mutation'
import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import { codexProviderHandle } from '../../../../shared/agent-session-provider-handle-encoding'
import type { AgentSessionCompletedFork } from '../../../../shared/rpc-contract/structured-agent-session-params'
import { hostTestAttachParams } from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  REST_TEST_SESSION as SESSION,
  type RestTestRig
} from '../../../native-chat/agent-session-wire/structured-agent-session-rest-test-rig'
import { QuirkyRuntimeService } from '../../quirky-runtime'
import type { RpcResponse } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { STRUCTURED_AGENT_SESSION_FORK_METHODS } from './structured-agent-session-fork'

const CLIENT = {
  clientId: 'device-1',
  clientKind: 'runtime' as const,
  clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}

let rig: RestTestRig
let publishTab: MockInstance<QuirkyRuntimeService['publishStructuredAgentSessionTab']>

// The host test data dates its ids at HOST_TEST_NOW, weeks ahead of the real clock the fork's own
// id is minted from; the ledger refuses ids dated past its skew, so every id here is dated now.
const operationIdNow = () => createStructuredAgentSessionOperationId(randomUUID)

/** A real runtime, so the dispatcher's own calls are the real ones; only what a fork's create asks
 *  of the runtime past the host is stood in: intent resolution, the workspace path and the tab. */
function forkRuntime(): QuirkyRuntimeService {
  const runtime = new QuirkyRuntimeService()
  vi.spyOn(runtime, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope }) => {
      const { providerHandle: _handle, ...resolved } = hostTestAttachParams(null)
      return { ...resolved, envelope: { ...resolved.envelope, ...envelope } }
    }
  )
  vi.spyOn(runtime, 'resolveStructuredAgentSessionLocalWorkspacePath').mockResolvedValue(null)
  publishTab = vi.spyOn(runtime, 'publishStructuredAgentSessionTab').mockResolvedValue(undefined)
  return runtime
}

async function fork(
  completed?: AgentSessionCompletedFork,
  expectedRuntimeFence: number | null = null
): Promise<RpcResponse | undefined> {
  const fields = completed ? { completed } : {}
  const replies: RpcResponse[] = []
  const dispatcher = new RpcDispatcher({
    runtime: forkRuntime(),
    methods: STRUCTURED_AGENT_SESSION_FORK_METHODS
  })
  await dispatcher.dispatchStreaming(
    {
      id: 'request-1',
      authToken: 'token',
      method: 'agentSession.fork',
      params: {
        ...fields,
        envelope: {
          sessionId: SESSION,
          clientOperationId: operationIdNow(),
          expectedRuntimeFence,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.fork',
            sessionId: SESSION,
            fields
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
  vi.restoreAllMocks()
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
    expect(rig.store.getRecord(String(sessionId))).toMatchObject({
      provider: 'codex',
      permissionMode: 'ask'
    })
    expect(publishTab).toHaveBeenCalledWith(expect.objectContaining({ sessionId }))
  })

  it.each(['accepted', 'unknown'] as const)(
    'publishes the side chat but only confirms provider-accepted delivery (%s)',
    async (delivery) => {
      const threadId = randomUUID()
      const acquire = rig.adapter.acquire.getMockImplementation()
      if (!acquire) {
        throw new Error('No scripted Codex acquisition')
      }
      rig.adapter.acquire.mockImplementation(async (input) => {
        const child = await acquire(input)
        if (input.identity.sessionId === SESSION) {
          return child
        }
        if (!child.link) {
          throw new Error('No scripted handle')
        }
        return {
          ...child,
          link: { ...child.link, handle: codexProviderHandle(threadId), origin: 'created' }
        }
      })
      rig.adapter.dispatch.mockResolvedValueOnce(
        delivery === 'accepted'
          ? {
              state: 'accepted',
              providerIdentity: { provider: 'codex', threadId, turnId: 'side-turn', ordinal: 0 }
            }
          : { state: 'unknown', reason: 'Answer lost' }
      )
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
      if (!attached.ok) {
        throw new Error(attached.refusal.message)
      }
      const journal = await rig.host.conversationJournal(SESSION)
      const context = { fence: attached.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      const question = { provider: 'quirky', clientMessageId: 'prior-question' } as const
      const reply = { provider: 'quirky', clientMessageId: 'prior-reply' } as const
      await journal.appendItem(
        question,
        {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Prior question' }]
        },
        context
      )
      await journal.appendItem(
        reply,
        {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Prior reply' }]
        },
        context
      )
      const result = await fork(
        { sideQuestion: 'Only in the side chat', throughItemId: agentJournalItemKey(reply) },
        attached.fence
      )
      const expectedDelivery = delivery === 'accepted' ? true : undefined
      expect(result).toMatchObject({ ok: true, result: { ok: true } })
      const answer = result?.ok && 'result' in result ? result.result : null
      if (
        !answer ||
        typeof answer !== 'object' ||
        !('sessionId' in answer) ||
        typeof answer.sessionId !== 'string'
      ) {
        throw new Error('No side chat id')
      }
      expect('questionAccepted' in answer ? answer.questionAccepted : undefined).toBe(
        expectedDelivery
      )
      const child = await rig.host.journalSnapshot(answer.sessionId)
      expect(child.items.map(({ itemId }) => itemId)).toContain(agentJournalItemKey(reply))
      expect(JSON.stringify(child)).toContain('Only in the side chat')
      expect(JSON.stringify(journal.snapshot())).not.toContain('Only in the side chat')
      expect(publishTab).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: answer.sessionId, activate: false })
      )
    }
  )
})
