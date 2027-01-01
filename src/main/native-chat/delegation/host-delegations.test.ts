import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { AgentSessionLaunchBounds } from '../../../shared/agent-session-launch-bounds'
import { openTestJournalHostDatabase } from '../agent-session-journal/journal-host-database-test-support'
import { createConsultService } from '../consult/consult-service'
import { createConsultRig, LEAD } from '../consult/consult-service.test-support'
import { createConsultSessionLifecycle } from '../consult/consult-session-lifecycle-hooks'
import { defaultDelegationRoutingPreferences } from '../../../shared/delegation/delegation-model-routing'
import { DelegationLedger, LEAD_RUN_ROOT_PREFIX, type LedgerTask } from './delegation-ledger'
import { HostDelegations } from './host-delegations'

const NEWER = { v: 2 }
const RUNNING_CHILD: LedgerTask = {
  id: 'admitted:task-1',
  role: 'required',
  reviews: false,
  workspaceId: 'workspace-1',
  writes: false,
  budgetMicros: 1_000_000
}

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

/** One HostDelegations on routing with exactly one task budget of shared funds left, whose
 *  ledger cannot be written, so a start past routing and payment fails at recording. */
function routingDelegation(
  rig: ReturnType<typeof createConsultRig>,
  startRefusal: (leadSessionId: string) => Promise<string | null>
) {
  rig.ports.payer = { startRefusal }
  const service = createConsultService(rig.ports)
  return new HostDelegations({
    engine: service.engine,
    journalDatabase: vi.fn(() => {
      throw new Error('Nothing may be recorded')
    }),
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
      budgetRemainingMicros: 1_000_000,
      catalogKnown: true
    })
  })
    .lifecycle(createConsultSessionLifecycle(service))
    .delegationOf?.(LEAD)
}

function askRead(
  delegationOf: ReturnType<typeof routingDelegation>,
  signal: AbortSignal,
  callId: string
) {
  return delegationOf?.start(
    {
      callId,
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
    signal
  )
}

it('releases the shared-budget hold when the payer refuses a launch', async () => {
  const rig = createConsultRig()
  const startRefusal = vi
    .fn(async (): Promise<string | null> => 'The loop is paused.')
    .mockResolvedValueOnce('The loop is paused.')
    .mockResolvedValue(null)
  const delegationOf = routingDelegation(rig, startRefusal)
  const refused = await askRead(delegationOf, new AbortController().signal, 'call-payer-1')
  expect(refused).toMatchObject({
    status: 'refused',
    text: expect.stringContaining('The loop is paused.')
  })
  // If the first hold had leaked, this start would defer on the exhausted budget instead of
  // reaching the recording failure.
  const second = await askRead(delegationOf, new AbortController().signal, 'call-payer-2')
  expect(second).toMatchObject({
    status: 'refused',
    text: expect.stringContaining('couldn’t record')
  })
})

it('releases the shared-budget hold when the caller aborts before launch', async () => {
  const rig = createConsultRig()
  const startRefusal = vi.fn(async (): Promise<string | null> => null)
  const delegationOf = routingDelegation(rig, startRefusal)
  const aborted = await askRead(delegationOf, AbortSignal.abort(), 'call-abort-1')
  expect(aborted).toMatchObject({
    status: 'refused',
    text: expect.stringContaining('closed before anything started')
  })
  const second = await askRead(delegationOf, new AbortController().signal, 'call-abort-2')
  expect(second).toMatchObject({
    status: 'refused',
    text: expect.stringContaining('couldn’t record')
  })
})

it('releases the shared-budget hold when the payer check itself throws', async () => {
  const rig = createConsultRig()
  const startRefusal = vi
    .fn(async (): Promise<string | null> => {
      throw new Error('payer down')
    })
    .mockRejectedValueOnce(new Error('payer down'))
    .mockResolvedValue(null)
  const delegationOf = routingDelegation(rig, startRefusal)
  await expect(askRead(delegationOf, new AbortController().signal, 'call-throw-1')).rejects.toThrow(
    'payer down'
  )
  const second = await askRead(delegationOf, new AbortController().signal, 'call-throw-2')
  expect(second).toMatchObject({
    status: 'refused',
    text: expect.stringContaining('couldn’t record')
  })
})

it.each([
  ['keeps a child its lead still runs', `${LEAD_RUN_ROOT_PREFIX}1`, LEAD, null],
  ['ends one whose lead is deleted', `${LEAD_RUN_ROOT_PREFIX}1`, 'deleted-session', 'failed'],
  ['ends a specialist that Quirky ran', 'delegation-1', LEAD, 'failed']
])('after a restart, %s', async (_name, id, leadSessionId, outcome) => {
  const folder = mkdtempSync(join(tmpdir(), 'quirky-host-delegations-'))
  const database = openTestJournalHostDatabase(folder)
  try {
    const root = { id, projectKey: 'project:workspace-1' }
    const ledger = new DelegationLedger(() => database, Date.now)
    ledger.open(root, { sessionId: leadSessionId, hostId: 'local' }, [RUNNING_CHILD])
    ledger.dispatch(root, RUNNING_CHILD.id)
    const rig = createConsultRig()
    rig.ports.stateDirectory = () => folder
    await new HostDelegations({
      engine: createConsultService(rig.ports).engine,
      journalDatabase: () => database,
      workspaceFolder: async () => folder,
      leadModel: async () => null,
      sessionCost: async () => null,
      hasExited: async () => true
    }).settleAfterRestart()
    expect(ledger.view(root)?.children[0]?.outcome).toBe(outcome)
  } finally {
    database.close()
    rmSync(folder, { recursive: true, force: true })
  }
})
