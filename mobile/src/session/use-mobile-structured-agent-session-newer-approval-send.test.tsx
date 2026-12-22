// A host's queue waits on any pending prompt. While every pending prompt is an approval this build
// cannot answer, a send goes out without `delivery` and starts a turn, whose card cancel works.

import { act } from 'react-test-renderer'
import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../src/shared/agent-session-journal-types'
import { journalSnapshot, structuredSessionHost } from './mobile-structured-session.test-fixture'
import { CAPABLE, mutationOk } from './use-mobile-structured-agent-session-queued.test-fixture'

function approval(subject: Record<string, unknown>): AgentJournalRenderItem {
  return JSON.parse(
    JSON.stringify({
      itemId: `approval-${String(subject.kind)}`,
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'approval',
        title: 'Review',
        detail: null,
        subject,
        options: [{ id: 'allow', label: 'Approve' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      }
    })
  )
}

async function mount(
  host: ReturnType<typeof structuredSessionHost>,
  items: AgentJournalRenderItem[]
) {
  return host.mount(
    { agent: 'claude', hostSupport: CAPABLE, appendComposerText: () => true },
    journalSnapshot(items)
  )
}

async function sentDelivery(items: AgentJournalRenderItem[]): Promise<unknown> {
  const host = structuredSessionHost({
    'agentSession.send': mutationOk({ clientMessageId: 'client-1' })
  })
  const hook = await mount(host, items)
  await act(async () => {
    await hook.current.sendWithOutcome('carry on')
  })
  return host.request('agentSession.send').params.delivery
}

it('sends without queueing while every pending prompt is one this build cannot answer', async () => {
  expect(await sentDelivery([approval({ kind: 'diff', path: 'a.ts' })])).toBeUndefined()
})

it('still queues beside a prompt this build can answer', async () => {
  expect(
    await sentDelivery([
      approval({ kind: 'diff', path: 'a.ts' }),
      approval({ kind: 'plan', text: 'do it' })
    ])
  ).toBe('queue-if-active')
})

const RUNNING_TURN: AgentJournalRenderItem = {
  itemId: 'turn-1',
  revision: 1,
  sequence: 2,
  observedAt: 1,
  body: { kind: 'turn', turnId: 'provider-turn', state: 'running' }
}

/** What the composer says a send does while this phone's Stop is still in flight. */
async function afterStop(items: AgentJournalRenderItem[]): Promise<unknown> {
  // The Stop's request stays in flight, so the phone keeps reading Stopping.
  const host = structuredSessionHost({ 'agentSession.cancel': () => new Promise(() => undefined) })
  const hook = await mount(host, [RUNNING_TURN, ...items])
  act(() => hook.current.cancel())
  expect(hook.current.turnIndicator.stopping).toBe(true)
  return hook.current.turnIndicator.afterStop
}

it('says a send after a Stop is sent, not queued, while every pending prompt is one this build cannot answer', async () => {
  expect(await afterStop([approval({ kind: 'diff', path: 'a.ts' })])).toBe('send')
})

it('says a send after a Stop is queued beside a prompt this build can answer', async () => {
  expect(await afterStop([approval({ kind: 'plan', text: 'do it' })])).toBe('queue')
})
