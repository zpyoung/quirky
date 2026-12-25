import { expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import type { WorkflowSnapshot } from '../../../../src/shared/rpc-contract/agent-session-workflow-params'
import type { StructuredAgentLatestWorkflow } from '../../../../src/shared/structured-agent-session-latest-workflow'
import { mountHook } from '../../test-support/mounted-react'
import { rpcOk } from '../../test-support/rpc-test-client'
import { journalSnapshot, structuredSessionHost } from '../mobile-structured-session.test-fixture'
import { SESSION_ID } from '../use-mobile-structured-agent-session-queued.test-fixture'
import { useMobileWorkflow } from './WorkflowCard'

const instanceId = '6f1c2f0e-3f0a-4c56-9d8e-0a4f5d1b7c11'
const step = (revision: number): WorkflowSnapshot => ({
  instanceId,
  revision,
  active: true,
  suspended: true
})
const newestRow: AgentJournalRenderItem = {
  itemId: 'reply',
  revision: 1,
  sequence: 500,
  observedAt: 500,
  body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'researching' }] }
}
const startRow = (revision: number): AgentJournalRenderItem => ({
  itemId: 'workflow',
  revision,
  sequence: 3,
  observedAt: 3,
  body: {
    kind: 'plugin-workflow',
    version: 1,
    sessionId: SESSION_ID,
    provider: 'codex',
    pluginKey: 'quirky.brainstorm',
    workflowId: 'brainstorm',
    instanceId,
    revision,
    payload: {}
  }
})

it('reads and follows a workflow that started before the loaded rows', async () => {
  let current = step(4)
  const host = structuredSessionHost({ 'agentSession.workflow.read': () => rpcOk(current) })
  const tail = journalSnapshot([newestRow], 500)
  tail.page.hasOlder = true
  const chat = await host.mount({}, tail)

  // The change stream is one per connection and says `ready` once, so a later chat hears nothing.
  const source = { client: host.client, sessionId: SESSION_ID }
  const workflow = mountHook(
    (latest: StructuredAgentLatestWorkflow | undefined) => useMobileWorkflow(source, latest),
    chat.current.latestWorkflow
  )
  await vi.waitFor(() => expect(workflow.current.snapshot?.revision).toBe(4))

  current = step(5)
  host.emit({
    type: 'batch',
    sessionId: SESSION_ID,
    batch: {
      cursor: { epoch: 'epoch-1', sequence: 501 },
      items: [startRow(5)],
      removedItemIds: [],
      submissions: []
    }
  })
  await vi.waitFor(() => expect(chat.current.latestWorkflow?.item?.revision).toBe(5))
  await workflow.rerenderAsync(chat.current.latestWorkflow)
  await vi.waitFor(() => expect(workflow.current.snapshot?.revision).toBe(5))
  expect(chat.current.turnJournal.items).toEqual([newestRow])
})
