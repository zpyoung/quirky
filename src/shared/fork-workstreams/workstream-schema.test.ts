import { describe, expect, it } from 'vitest'
import { projectActivityForWire } from './workstream-activity-wire'
import { precedentAllows } from './workstream-decision-rules'
import { PIPELINE_ACTIVITY_KIND_VALUES, workstreamSchema } from './workstream-schema'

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

function validSettlement() {
  return {
    by: 'user',
    optionId: 'a',
    text: null,
    precedentId: null,
    reopened: false,
    at: '2026-12-03T00:00:00.000Z'
  }
}

function validDecision() {
  return {
    id: 'dec_01J0000000000000000000000',
    number: 1,
    question: 'Which approach?',
    options: [{ id: 'a', label: 'A' }],
    presented: null,
    refs: { todoIds: [], workerSessionIds: [] },
    floor: null,
    source: { kind: 'orchestrator', workerSessionId: null, requestId: null },
    state: 'settled',
    askId: null,
    batchId: null,
    sentAt: null,
    settlement: validSettlement(),
    history: [],
    retired: false,
    createdAt: '2026-12-03T00:00:00.000Z',
    updatedAt: '2026-12-03T00:00:00.000Z'
  }
}

function validRule() {
  return {
    id: 'rule_01J0000000000000000000000',
    text: 'Prefer small PRs',
    createdBy: 'user',
    fromDecisionId: null,
    createdAt: '2026-12-03T00:00:00.000Z',
    removedAt: null
  }
}

describe('workstreamSchema', () => {
  it('round-trips a full valid record, adding the liaison and summary defaults', () => {
    const record = validRecord()
    expect(workstreamSchema.parse(record)).toEqual({
      ...record,
      settings: {
        ...record.settings,
        liaisonEnabled: false,
        autoApproveWorkerStarts: false,
        markReadyAfterQa: false
      },
      liaison: null,
      decisions: [],
      rules: [],
      liaisonSummaries: [],
      liaisonSummarySeenVersion: 0,
      lastOrchestratorReportAt: null,
      anchorRepoId: null,
      pipelineRun: null,
      oneOff: null,
      authorship: {},
      authorshipTrackedSince: null
    })
  })

  it('loads a record written before the liaison summary with its defaults, keeping schemaVersion 1', () => {
    const parsed = workstreamSchema.parse(validRecord())
    expect(parsed.schemaVersion).toBe(1)
    expect(parsed.liaisonSummaries).toEqual([])
    expect(parsed.liaisonSummarySeenVersion).toBe(0)
    expect(parsed.lastOrchestratorReportAt).toBeNull()
    expect(workstreamSchema.safeParse({ ...validRecord(), schemaVersion: 2 }).success).toBe(false)
  })

  it('keeps stored summary versions, the seen marker and the report time', () => {
    const summary = {
      version: 3,
      whereThingsStand: 'API merged',
      next: 'Open the UI PR',
      risks: '',
      reason: 'report',
      writtenAt: '2026-12-03T11:48:00.000Z'
    }
    const parsed = workstreamSchema.parse({
      ...validRecord(),
      liaisonSummaries: [summary, { ...summary, version: 4, reason: 'from-the-future' }],
      liaisonSummarySeenVersion: 3,
      lastOrchestratorReportAt: '2026-12-03T11:47:00.000Z'
    })
    expect(parsed.liaisonSummaries?.[0]).toEqual(summary)
    expect(parsed.liaisonSummaries?.[1]?.reason).toBe('report')
    expect(parsed.liaisonSummarySeenVersion).toBe(3)
    expect(parsed.lastOrchestratorReportAt).toBe('2026-12-03T11:47:00.000Z')
  })

  it('loads a record written before the liaison with empty ledger defaults', () => {
    const parsed = workstreamSchema.parse(validRecord())
    expect(parsed.decisions).toEqual([])
    expect(parsed.rules).toEqual([])
    expect(parsed.liaison).toBeNull()
    expect(parsed.settings.liaisonEnabled).toBe(false)
  })

  it('falls back to the safe value for an unknown floor, state and actor', () => {
    const record = {
      ...validRecord(),
      decisions: [
        {
          ...validDecision(),
          floor: 'xyz',
          state: 'queued',
          settlement: { ...validSettlement(), by: 'robot' }
        }
      ],
      members: [{ ...validRecord().members[0], addedBy: 'robot' }]
    }
    const parsed = workstreamSchema.parse(record)
    expect(parsed.decisions?.[0]?.floor).toBe('irreversible')
    expect(parsed.decisions?.[0]?.state).toBe('waiting-on-you')
    expect(parsed.decisions?.[0]?.settlement?.by).toBe('liaison')
    expect(parsed.members[0]?.addedBy).toBe('orchestrator')
  })

  it('never takes a precedent from a settler this build does not know', () => {
    const record = {
      ...validRecord(),
      decisions: [
        {
          ...validDecision(),
          id: 'dec_prior',
          floor: null,
          retired: false,
          settlement: { ...validSettlement(), by: 'future-agent' }
        },
        {
          ...validDecision(),
          id: 'dec_target',
          number: 2,
          state: 'waiting-on-you',
          settlement: null
        }
      ]
    }
    const parsed = workstreamSchema.parse(record)
    const [prior, target] = parsed.decisions ?? []
    if (!prior || !target) {
      throw new Error('expected two parsed decisions')
    }
    expect(prior.settlement?.by).toBe('liaison')
    expect(precedentAllows(parsed, target, 'dec_prior')).toBe(false)
  })

  it('accepts the liaison actor and falls back for an unknown liaison state', () => {
    const record = {
      ...validRecord(),
      liaison: {
        agent: 'claude',
        model: null,
        agentSessionId: null,
        providerSessionId: null,
        runId: 'run2',
        state: 'hibernating',
        restarts: []
      },
      todos: [{ ...validRecord().todos[0], createdBy: 'liaison' }]
    }
    const parsed = workstreamSchema.parse(record)
    expect(parsed.liaison?.state).toBe('stopped')
    expect(parsed.todos[0]?.createdBy).toBe('liaison')
  })

  it('keeps unknown fields on decisions, rules and the liaison through a parse', () => {
    const record = {
      ...validRecord(),
      decisions: [{ ...validDecision(), futureField: 'kept' }],
      rules: [{ ...validRule(), futureField: 'kept' }]
    }
    const parsed = workstreamSchema.parse(record)
    expect(parsed.decisions?.[0]).toMatchObject({ futureField: 'kept' })
    expect(parsed.rules?.[0]).toMatchObject({ futureField: 'kept' })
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

  it('loads a pre-pipelines record with pipeline and authorship defaults', () => {
    const parsed = workstreamSchema.parse(validRecord())
    expect(parsed.anchorRepoId).toBeNull()
    expect(parsed.pipelineRun).toBeNull()
    expect(parsed.authorship).toEqual({})
    expect(parsed.authorshipTrackedSince).toBeNull()
  })

  it('falls back for unknown decision floor/source and defaults settlement.withdrawn and decision.stage', () => {
    const parsed = workstreamSchema.parse({
      ...validRecord(),
      decisions: [
        validDecision(),
        {
          ...validDecision(),
          id: 'dec_01J0000000000000000000001',
          number: 2,
          floor: 'future-floor',
          source: { kind: 'future-source', workerSessionId: null, requestId: null }
        },
        {
          ...validDecision(),
          id: 'dec_01J0000000000000000000002',
          number: 3,
          floor: 'required-stage',
          source: { kind: 'pipeline', workerSessionId: null, requestId: 'pipeline:1' }
        }
      ]
    })
    expect(parsed.decisions?.[0]?.settlement?.withdrawn).toBe(false)
    expect(parsed.decisions?.[0]?.stage).toBeNull()
    expect(parsed.decisions?.[1]?.floor).toBe('irreversible')
    expect(parsed.decisions?.[1]?.source.kind).toBe('orchestrator')
    expect(parsed.decisions?.[2]?.floor).toBe('required-stage')
    expect(parsed.decisions?.[2]?.source.kind).toBe('pipeline')
  })

  it.each(PIPELINE_ACTIVITY_KIND_VALUES)(
    'projects pipeline activity %s to milestone with pipelineKind',
    (kind) => {
      const entry = {
        at: '2026-12-07T00:00:00.000Z',
        kind,
        summary: 'pipeline transition',
        subject: 'stage_1'
      }
      expect(projectActivityForWire(entry)).toEqual({
        ...entry,
        kind: 'milestone',
        pipelineKind: kind
      })
    }
  )
})
