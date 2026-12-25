import { expect, it, vi } from 'vitest'
import type { AgentSessionLaunchBounds } from '../../../shared/agent-session-launch-bounds'
import { createConsultService } from '../consult/consult-service'
import { createConsultRig, LEAD } from '../consult/consult-service.test-support'
import { createConsultSessionLifecycle } from '../consult/consult-session-lifecycle-hooks'
import { HostDelegations } from './host-delegations'

const NEWER = { v: 2 }

it.each<[string, AgentSessionLaunchBounds | typeof NEWER]>([
  ['a time limit', { v: 1, activeMs: 60_000 }],
  ['a cost limit', { v: 1, costMicros: 1_000_000 }],
  ['no settings of the person', { v: 1, isIsolated: true }],
  ['read-only tools', { v: 1, isIsolated: true, access: 'read-only' }],
  ['bounds of a newer build', NEWER]
])('starts no specialist for a chat with %s', async (_name, launchBounds) => {
  const rig = createConsultRig()
  Object.assign(rig.records.get(LEAD) ?? {}, { launchBounds })
  const service = createConsultService(rig.ports)
  const journalDatabase = vi.fn(() => {
    throw new Error('Nothing may be recorded')
  })
  const { delegationOf } = new HostDelegations({
    engine: service.engine,
    journalDatabase,
    workspaceFolder: async () => '/workspace',
    leadModel: async () => 'standin',
    sessionCost: async () => null,
    hasExited: async () => true
  }).lifecycle(createConsultSessionLifecycle(service))

  const answer = await delegationOf?.(LEAD)?.start(
    {
      callId: 'call-1',
      background: false,
      leadTools: ['read'],
      tasks: [
        {
          kind: 'investigate',
          title: 'Read',
          question: 'What does it do?',
          deliverable: 'one line',
          paths: [],
          minutes: 10,
          budgetUsd: 1
        }
      ]
    },
    new AbortController().signal
  )

  expect(answer).toMatchObject({
    status: 'refused',
    text: expect.stringContaining('started with limits')
  })
  expect(rig.created).toEqual([])
  expect(journalDatabase).not.toHaveBeenCalled()
})
