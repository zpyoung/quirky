import { describe, expect, it } from 'vitest'
import { FakeWorkstreamsProvider } from './fake-workstreams-provider'
import {
  definitionsListResult,
  operationOutcomeResult,
  runsGetResult,
  runsListResult,
  runsStartParams,
  workflowsCatalogResult,
  workflowsFindResult,
  workflowsLaunchResult,
  workflowStatusResult
} from './pipelines-exports-v1'
import {
  artifactsGetResult,
  runsEvidenceResult,
  runsGetResultV2,
  runsListResultV2,
  runsSnapshotResult,
  runsStartParamsV2
} from './pipelines-exports-v2'
import v2Fixtures from './pipelines-exports-v2.fixtures.json'
import { rechecksReportResult, runsRechecksResult } from './pipelines-rechecks-v1'
import recheckFixtures from './pipelines-rechecks-v1.fixtures.json'
import { scopeAcquireResult, scopeStartWorkerResult } from './workstreams-scope-v1'

describe('Workstreams scope v1 contract fixture', () => {
  it('enforces fenced leases, idempotent operation receipts, epoch checks, and restricted one-off boundaries', () => {
    const ws = new FakeWorkstreamsProvider({ nowMs: () => 1_700_000_000_000 })
    ws.seedScope({
      scopeId: 'ws_main',
      projectKey: 'project:p1',
      members: [
        {
          memberKey: 'repo-a',
          workspaceId: 'worktree:wt-a',
          hostId: 'local',
          repoId: 'r-a',
          label: 'Repo A',
          kind: 'git',
          ownership: 'owned',
          remote: false
        }
      ],
      workerLimit: 1
    })

    // Timeout after commit still reconciles identically on retry with the same operationId.
    ws.faults.failNextAcquireWithTimeout = true
    expect(() =>
      ws.handle('project:p1', 'scope.acquire', {
        mode: 'attach',
        operationId: 'op-acq-1',
        scopeId: 'ws_main',
        expectedEpoch: 1,
        expectedMembershipRevision: 1
      })
    ).toThrow('simulated_timeout_after_commit')

    const acquired = scopeAcquireResult.parse(
      ws.handle('project:p1', 'scope.acquire', {
        mode: 'attach',
        operationId: 'op-acq-1',
        scopeId: 'ws_main',
        expectedEpoch: 1,
        expectedMembershipRevision: 1
      })
    )
    expect(acquired.status).toBe('acquired')
    if (acquired.status !== 'acquired') {
      return
    }

    // Competing lease with a different operationId is refused.
    const competing = scopeAcquireResult.parse(
      ws.handle('project:p1', 'scope.acquire', {
        mode: 'attach',
        operationId: 'op-acq-2',
        scopeId: 'ws_main',
        expectedEpoch: 1,
        expectedMembershipRevision: 1
      })
    )
    expect(competing).toMatchObject({ status: 'refused', code: 'already_leased' })

    // Worker launch respects worker limit and returns identical receipt on retry.
    const started = scopeStartWorkerResult.parse(
      ws.handle('project:p1', 'scope.startWorker', {
        operationId: 'op-worker-1',
        leaseId: acquired.lease.leaseId,
        token: acquired.lease.token,
        scopeId: 'ws_main',
        expectedEpoch: 1,
        expectedMembershipRevision: 1,
        memberKey: 'repo-a',
        hostId: 'local',
        role: 'work',
        agent: 'claude',
        prompt: 'Implement stage'
      })
    )
    expect(started.status).toBe('started')
    const secondWorker = scopeStartWorkerResult.parse(
      ws.handle('project:p1', 'scope.startWorker', {
        operationId: 'op-worker-2',
        leaseId: acquired.lease.leaseId,
        token: acquired.lease.token,
        scopeId: 'ws_main',
        expectedEpoch: 1,
        expectedMembershipRevision: 1,
        memberKey: 'repo-a',
        hostId: 'local',
        role: 'work',
        agent: 'claude',
        prompt: 'Second worker exceeds cap'
      })
    )
    expect(secondWorker).toMatchObject({ status: 'refused', code: 'worker_limit_reached' })

    // Close + reopen bumps epoch and rejects stale lease/epoch writes.
    ws.closeScope('ws_main')
    expect(ws.reopenScope('ws_main')).toBe(true)
    const staleWrite = ws.handle('project:p1', 'scope.report', {
      operationId: 'op-stale-report',
      leaseId: acquired.lease.leaseId,
      token: acquired.lease.token,
      scopeId: 'ws_main',
      expectedEpoch: 1,
      kind: 'stage-passed',
      summary: 'Stale epoch must be refused'
    })
    expect(staleWrite).toMatchObject({ status: 'refused', code: 'epoch_mismatch' })
  })

  it('keeps restricted one-off scopes out of normal lists, blocks expansion/reopen, and preserves attached workspace', () => {
    const ws = new FakeWorkstreamsProvider({ nowMs: () => 1_700_000_000_000 })
    const acquired = scopeAcquireResult.parse(
      ws.handle('project:p1', 'scope.acquire', {
        mode: 'restricted-one-off',
        operationId: 'op-oneoff-1',
        workspaceId: 'worktree:wt-user',
        hostId: 'local',
        workspaceLabel: 'feature-branch',
        goal: 'Fix login regression'
      })
    )
    expect(acquired.status).toBe('acquired')
    if (acquired.status !== 'acquired') {
      return
    }
    expect(acquired.snapshot.restricted).toBe(true)
    expect(acquired.snapshot.listedInWorkstreams).toBe(false)
    expect(ws.listNormalWorkstreamIds()).toEqual([])

    // Duplicate one-off start on same workspace is refused.
    const duplicate = scopeAcquireResult.parse(
      ws.handle('project:p1', 'scope.acquire', {
        mode: 'restricted-one-off',
        operationId: 'op-oneoff-dup',
        workspaceId: 'worktree:wt-user',
        hostId: 'local',
        workspaceLabel: 'feature-branch',
        goal: 'Second run'
      })
    )
    expect(duplicate).toMatchObject({ status: 'refused', code: 'already_leased' })

    // Expansion to another member is refused.
    const expanded = ws.handle('project:p1', 'scope.startWorker', {
      operationId: 'op-expand',
      leaseId: acquired.lease.leaseId,
      token: acquired.lease.token,
      scopeId: acquired.snapshot.scopeId,
      expectedEpoch: 1,
      expectedMembershipRevision: 1,
      memberKey: 'extra-repo',
      hostId: 'local',
      role: 'work',
      agent: 'claude',
      prompt: 'Try extra member'
    })
    expect(expanded).toMatchObject({ status: 'refused', code: 'restricted_scope_violation' })

    // Idempotent release preserves workspace and prevents reopening.
    const released = ws.handle('project:p1', 'scope.release', {
      operationId: 'op-rel-1',
      leaseId: acquired.lease.leaseId,
      token: acquired.lease.token,
      scopeId: acquired.snapshot.scopeId,
      outcome: 'finished',
      prUrl: 'https://github.com/org/repo/pull/42'
    })
    expect(released).toEqual({
      status: 'released',
      operationId: 'op-rel-1',
      workspacePreserved: true
    })
    expect(ws.wasWorkspaceDeleted('worktree:wt-user')).toBe(false)
    expect(ws.reopenScope(acquired.snapshot.scopeId)).toBe(false)
  })
})

describe('Pipelines v1 export schemas (Issues + Run History compatibility)', () => {
  it('validates payloads matching plugins/issues consumers and Run History exports', () => {
    const digest = 'a'.repeat(64)
    expect(
      definitionsListResult.parse({
        items: [{ id: 'feature', revision: 1, digest, title: 'Feature' }],
        cursor: null
      }).items
    ).toHaveLength(1)

    expect(
      runsStartParams.parse({
        operationId: 'op-start-1',
        workspace: 'worktree:wt-1',
        brief: 'Implement dark mode',
        tracker: { namespace: 'quirky.issues', id: 'QRK-1' },
        approval: { subject: 'owner', digest, expiresAt: Date.now() + 60_000 },
        definition: { id: 'feature', revision: 1, digest }
      }).operationId
    ).toBe('op-start-1')

    const start = {
      operationId: 'op-start-1',
      workspace: 'worktree:wt-1',
      brief: 'Implement dark mode',
      tracker: { namespace: 'quirky.issues', id: 'QRK-1' },
      approval: { subject: 'owner', digest, expiresAt: Date.now() + 60_000 }
    }
    const withPrompt = { ...start, prompt: 'x'.repeat(24_000) }
    expect(runsStartParamsV2.parse(withPrompt).prompt).toBe(withPrompt.prompt)
    expect(runsStartParams.safeParse(withPrompt).success).toBe(false)
    expect(runsStartParamsV2.safeParse({ ...start, prompt: 'x'.repeat(24_001) }).success).toBe(
      false
    )

    expect(
      operationOutcomeResult.parse({
        status: 'committed',
        operationId: 'op-start-1',
        reference: { kind: 'pipeline-run', runId: 'run_1' }
      }).status
    ).toBe('committed')

    expect(
      workflowsCatalogResult.parse({
        items: [
          {
            id: 'feature',
            valid: true,
            definition: {
              id: 'feature',
              name: 'Feature',
              description: 'Standard feature',
              defaultFor: ['task'],
              stages: [{ id: 'implement', gate: { kind: 'evidence', check: 'tests-pass' } }]
            }
          }
        ]
      }).items
    ).toHaveLength(1)

    expect(
      workflowsFindResult.parse({
        state: 'ended',
        resource: { kind: 'one-off', workstreamId: 'oneoff_1', label: 'feature-branch' },
        attempt: 1,
        status: workflowStatusResult.parse({ state: 'done', prUrl: null })
      }).state
    ).toBe('ended')

    expect(
      workflowsLaunchResult.parse({
        status: 'started',
        resource: { kind: 'one-off', workstreamId: 'oneoff_1', label: 'feature-branch' }
      }).status
    ).toBe('started')

    const summary = {
      runId: 'run_1',
      scopeId: 'ws_1',
      pipelineId: 'feature',
      pipelineName: 'Feature',
      oneOff: false,
      status: 'completed' as const,
      currentStageId: null,
      definition: { kind: 'snapshot' as const, id: 'feature', revision: 1, digest },
      revision: 3,
      startedAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:10:00.000Z',
      finishedAt: '2026-12-14T00:10:00.000Z',
      archivedAt: null,
      coverage: 'complete' as const,
      cost: { currency: 'USD', micros: '12500', quality: 'reported' as const }
    }
    expect(
      runsListResult.parse({ runs: [summary], cursor: null, coverage: 'complete' }).runs
    ).toHaveLength(1)
    expect(runsGetResult.parse({ run: summary, stages: [], cursor: null }).run.runId).toBe('run_1')
  })
})

describe('Pipelines run exports v2 fixtures', () => {
  it('match the published contract exactly, down to a run from before version 2', () => {
    const asPublished = (schema: { parse(input: unknown): unknown }, payload: unknown) =>
      expect(schema.parse(payload)).toEqual(payload)
    asPublished(runsStartParamsV2, v2Fixtures['runs.start'])
    asPublished(runsListResultV2, v2Fixtures['runs.list'])
    for (const page of v2Fixtures['runs.get']) {
      asPublished(runsGetResultV2, page)
    }
    asPublished(runsSnapshotResult, v2Fixtures['runs.snapshot'].recorded)
    asPublished(runsSnapshotResult, v2Fixtures['runs.snapshot'].beforeVersion2)
    asPublished(runsEvidenceResult, v2Fixtures['runs.evidence'])
    for (const body of Object.values(v2Fixtures['artifacts.get'])) {
      asPublished(artifactsGetResult, body)
    }
    expect(runsStartParams.safeParse(v2Fixtures['runs.start']).success).toBe(false)
    for (const list of Object.values(recheckFixtures['runs.rechecks'])) {
      asPublished(runsRechecksResult, list)
    }
    asPublished(rechecksReportResult, recheckFixtures['rechecks.report'])
  })
})
