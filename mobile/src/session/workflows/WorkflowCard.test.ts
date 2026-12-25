import { act } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import type {
  WorkflowRoute,
  WorkflowSnapshot
} from '../../../../src/shared/rpc-contract/agent-session-workflow-params'
import type { StructuredAgentLatestWorkflow } from '../../../../src/shared/structured-agent-session-latest-workflow'
import { mountHook, mountHookAsync } from '../../test-support/mounted-react'
import { rpcOk, rpcTestClient } from '../../test-support/rpc-test-client'
import { markRpcDeliveryUnknown } from '../../transport/rpc-delivery-ambiguity'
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

it('hands a failed start to the composer, not to the card of an earlier workflow', async () => {
  const route: WorkflowRoute = {
    pluginKey: 'quirky.brainstorm',
    generation: 'generation-1',
    revision: 'revision-1',
    workflow: {
      id: 'brainstorm',
      slashCommand: 'brainstorm',
      title: 'Brainstorm',
      handler: 'brainstorm',
      schemaVersion: 1,
      surfaces: ['composer', 'transcript'],
      tools: [{ id: 'show', description: 'Show a step', input: 'json' }]
    }
  }
  const client = rpcTestClient((method) => {
    switch (method) {
      case 'plugins.workflowCatalog':
        return rpcOk([route])
      case 'agentSession.history':
        return rpcOk({ ok: true, page: { fence: 1 } })
      case 'agentSession.workflow.read':
        return rpcOk({ ...step(4), active: false })
      default:
        throw markRpcDeliveryUnknown(new Error('Connection lost'))
    }
  })
  const onStartError = vi.fn()
  const source = { client, sessionId: SESSION_ID }
  const latest: StructuredAgentLatestWorkflow = { item: null }
  const workflow = await mountHookAsync(
    () => useMobileWorkflow(source, latest, onStartError),
    undefined
  )
  await vi.waitFor(() => expect(workflow.current.snapshot?.revision).toBe(4))

  await act(async () => {
    expect(await workflow.current.start(route, 'Redesign the export page')).toBe(false)
  })

  expect(onStartError.mock.calls).toEqual([
    ["Quirky couldn't confirm what happened. Check the chat."]
  ])
  expect(workflow.current.error).toBe('')
})
