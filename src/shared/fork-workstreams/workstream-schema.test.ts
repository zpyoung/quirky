import { describe, expect, it } from 'vitest'
import { workstreamSchema } from './workstream-schema'

function validRecord() {
  return {
    id: 'ws_01J0000000000000000000000',
    schemaVersion: 1,
    name: 'Checkout tax',
    slug: 'acme-412-checkout-tax',
    ownerHostId: 'h1',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    archivedAt: null,
    tracker: {
      provider: 'jira',
      key: 'ACME-412',
      url: 'https://example.atlassian.net/browse/ACME-412',
      title: 'Checkout tax'
    },
    branchBase: 'you/acme-412-checkout-tax',
    settings: { workerCap: 4, defaultWorkerAgent: null },
    home: { hostId: 'h1', workspaceKey: 'folder:f1', folderPath: '/tmp/ws' },
    orchestrator: {
      agent: 'claude',
      model: null,
      agentSessionId: 's1',
      providerSessionId: null,
      state: 'running',
      restarts: []
    },
    runId: 'run1',
    members: [
      {
        hostId: 'h1',
        workspaceKey: 'worktree:w1',
        ownership: 'owned',
        repoIdentity: 'github.com/acme/web',
        branch: 'you/acme-412-checkout-tax',
        addedAt: '2026-12-01T00:00:00.000Z',
        addedBy: 'orchestrator'
      }
    ],
    todos: [
      {
        id: 't1',
        text: 'Add tax line',
        state: 'open',
        ownerSessionId: null,
        createdBy: 'user',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z'
      }
    ],
    activity: [
      {
        at: '2026-12-01T00:00:00.000Z',
        kind: 'worktree-created',
        summary: 'created',
        subject: 'w1'
      }
    ]
  }
}

describe('workstreamSchema', () => {
  it('round-trips a full valid record', () => {
    const record = validRecord()
    expect(workstreamSchema.parse(record)).toEqual(record)
  })

  it('accepts unknown top-level fields and unknown enum values', () => {
    const record = {
      ...validRecord(),
      futureField: 1,
      members: [{ ...validRecord().members[0], ownership: 'borrowed' }]
    }
    const parsed = workstreamSchema.parse(record)
    expect(parsed.members[0]?.ownership).toBe('attached')
  })

  it.each([0, 17, 2.5])('rejects workerCap %s', (workerCap) => {
    const record = { ...validRecord(), settings: { workerCap, defaultWorkerAgent: null } }
    expect(workstreamSchema.safeParse(record).success).toBe(false)
  })

  it('defaults a missing workerCap to 4', () => {
    const record = { ...validRecord(), settings: { defaultWorkerAgent: null } }
    expect(workstreamSchema.parse(record).settings.workerCap).toBe(4)
  })

  it('rejects more than 500 activity entries', () => {
    const entry = validRecord().activity[0]
    const record = { ...validRecord(), activity: Array.from({ length: 501 }, () => entry) }
    expect(workstreamSchema.safeParse(record).success).toBe(false)
  })
})
