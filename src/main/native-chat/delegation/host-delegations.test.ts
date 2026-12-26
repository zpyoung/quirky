import { expect, it, vi } from 'vitest'
import type { AgentSessionLaunchBounds } from '../../../shared/agent-session-launch-bounds'
import { createConsultService } from '../consult/consult-service'
import { createConsultRig, LEAD } from '../consult/consult-service.test-support'
import { createConsultSessionLifecycle } from '../consult/consult-session-lifecycle-hooks'
import { defaultDelegationRoutingPreferences } from '../../../shared/delegation/delegation-model-routing'
import { HostDelegations } from './host-delegations'

const NEWER = { v: 2 }

const LIMITS: [string, AgentSessionLaunchBounds | typeof NEWER][] = [
  ['a time limit', { v: 1, activeMs: 60_000 }],
  ['a cost limit', { v: 1, costMicros: 1_000_000 }],
  ['no settings of the person', { v: 1, isIsolated: true }],
  ['read-only tools', { v: 1, isIsolated: true, access: 'read-only' }],
  ['bounds of a newer build', NEWER]
]

/** What the lead hears when it hands out one task, for which nothing may be recorded or made. */
async function refusedStart(rig: ReturnType<typeof createConsultRig>) {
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
  expect(rig.created).toEqual([])
  expect(journalDatabase).not.toHaveBeenCalled()
  return answer
}

it.each(LIMITS)('starts no specialist for a chat with %s', async (_name, launchBounds) => {
  const rig = createConsultRig()
  Object.assign(rig.records.get(LEAD) ?? {}, { launchBounds })
  expect(await refusedStart(rig)).toMatchObject({
    status: 'refused',
    text: expect.stringContaining('started with limits')
  })
})

it('starts no specialist for a chat whose loop pays for no more, and says why', async () => {
  const rig = createConsultRig()
  const startRefusal = vi.fn(async () => 'The loop is paused.')
  rig.ports.payer = { startRefusal }
  expect(await refusedStart(rig)).toMatchObject({
    status: 'refused',
    text: expect.stringContaining('The loop is paused.')
  })
  expect(startRefusal).toHaveBeenCalledWith(LEAD)
})

it('defers a delegation when routing finds the shared budget exhausted, starting nothing', async () => {
  const rig = createConsultRig()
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
    hasExited: async () => true,
    modelRouting: async () => ({
      preferences: { ...defaultDelegationRoutingPreferences(), enabled: true },
      leadRef: { agent: 'standin-agent', model: 'standin' },
      candidates: [
        {
          ref: { agent: 'standin-agent', model: 'standin' },
          available: true,
          contextWindowTokens: null,
          privacy: null,
          price: null,
          flat: false
        }
      ],
      budgetRemainingMicros: 0,
      catalogKnown: true
    })
  }).lifecycle(createConsultSessionLifecycle(service))

  const answer = await delegationOf?.(LEAD)?.start(
    {
      callId: 'call-routing',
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
    text: expect.stringContaining('budget is exhausted')
  })
  expect(rig.created).toEqual([])
  expect(journalDatabase).not.toHaveBeenCalled()
})
