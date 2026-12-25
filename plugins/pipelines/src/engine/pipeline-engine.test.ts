import { describe, expect, it, vi } from 'vitest'
import { FakeWorkstreamsProvider } from '../contracts/fake-workstreams-provider'
import { scopeMemberSchema } from '../contracts/workstreams-scope-v1'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { DefinitionLibrary } from '../library/definition-library'
import { PipelinesDb } from '../store/pipelines-db'
import { PipelineEngine } from './pipeline-engine'
import { PipelineRunStore } from './run-store'
import { createFakeScopePort } from './scope-port'

function setupEngine(customGates?: Partial<GateExecutionPorts>) {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const library = new DefinitionLibrary(db, { persistFiles: false })
  const runs = new PipelineRunStore(db)
  const ws = new FakeWorkstreamsProvider({ nowMs: () => 1_700_000_000_000 })
  const scope = createFakeScopePort(ws)
  const head = 'a'.repeat(40)
  const gates: GateExecutionPorts = {
    async readWorkspaceState() {
      return {
        state: 'git',
        headOid: head,
        dirty: false,
        dirtyPaths: [],
        branch: 'feat/test',
        activeSessions: 0
      }
    },
    async runSnapshot() {
      return {
        status: 'completed',
        exitCode: 0,
        timedOut: false,
        stdout: 'all tests passed',
        stderr: '',
        headBefore: head,
        headAfter: head,
        sourceChanged: false,
        durationMs: 20
      }
    },
    ...customGates
  }
  const engine = new PipelineEngine({ runs, library, scope, gates, nowMs: () => 1_700_000_000_000 })
  ws.seedScope({
    scopeId: 'ws_1',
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
    ]
  })
  return { db, library, runs, ws, scope, gates, engine, head }
}

describe('PipelineEngine safety regressions (#1010-#1013) & concurrency', () => {
  it.each(['released', 'refused', 'reply lost'] as const)(
    'releases a refused initial read and retries with a live lease after cleanup is %s',
    async (cleanup) => {
      const read = vi.fn<GateExecutionPorts['readWorkspaceState']>()
      read.mockRejectedValueOnce(new Error('scope_denied'))
      const { db, engine, runs, library, scope, gates, head } = setupEngine({
        readWorkspaceState: read
      })
      const release = scope.release.bind(scope)
      if (cleanup !== 'released') {
        vi.spyOn(scope, 'release').mockImplementationOnce(async (projectKey, request) => {
          if (cleanup === 'refused') {
            return {
              status: 'refused',
              operationId: request.operationId,
              code: 'peer_unreachable',
              reason: 'Host disconnected'
            }
          }
          await release(projectKey, request)
          throw new Error('release reply lost')
        })
      }
      const input = { scopeId: 'ws_1', pipelineId: 'feature', operationId: 'op-read-denied' }
      try {
        await expect(engine.apply('project:p1', input)).rejects.toThrow(
          `This workstream has a workspace Quirky wouldn't let Pipelines read for this run: "Repo A", so nothing was started.`
        )
        expect(runs.getAppliedRun('project:p1', input.operationId)).toBeNull()
        read.mockResolvedValue({
          state: 'git',
          headOid: head,
          dirty: false,
          dirtyPaths: [],
          branch: 'feat/test',
          activeSessions: 0
        })
        const restarted = new PipelineEngine({ runs, library, scope, gates })
        const run = await restarted.apply('project:p1', input)
        expect(run.status).toBe('running')
        expect(run.stages.discovery?.startingCommitByMember['repo-a']).toBe(head)
        expect(
          await scope.report('project:p1', {
            operationId: 'report-after-retry',
            leaseId: run.lease!.leaseId,
            token: run.lease!.token,
            scopeId: run.scopeId,
            expectedEpoch: run.scopeEpoch,
            kind: 'test',
            mirrorToLiaison: false,
            summary: 'Retry holds a live scope lease'
          })
        ).toMatchObject({ status: 'recorded' })
        expect(await restarted.apply('project:p1', input)).toEqual(run)
      } finally {
        db.close()
      }
    }
  )

  // the owner saw "The pipeline did not start", then "This workstream could not be reserved".
  it.each(['acquire reply lost', 'run not saved'] as const)(
    'lets the next Run pipeline start after the first start failed (%s)',
    async (failure) => {
      const { db, engine, runs, scope } = setupEngine()
      if (failure === 'acquire reply lost') {
        const acquire = scope.acquire.bind(scope)
        vi.spyOn(scope, 'acquire').mockImplementationOnce(async (projectKey, request) => {
          await acquire(projectKey, request)
          throw new Error('request reply lost')
        })
      } else {
        vi.spyOn(runs, 'commitRun').mockImplementationOnce(() => {
          throw new Error('database is locked')
        })
        const saveReceipt = runs.saveReceipt.bind(runs)
        vi.spyOn(runs, 'saveReceipt').mockImplementation((...args) => {
          if (args[2] === 'engine.apply.rollback') {
            throw new Error('database is locked')
          }
          return saveReceipt(...args)
        })
      }
      try {
        await expect(
          engine.apply('project:p1', {
            scopeId: 'ws_1',
            pipelineId: 'feature',
            operationId: 'first-press'
          })
        ).rejects.toThrow(
          failure === 'acquire reply lost' ? 'request reply lost' : 'database is locked'
        )
        const run = await engine.apply('project:p1', {
          scopeId: 'ws_1',
          pipelineId: 'feature',
          operationId: 'second-press'
        })
        expect(run.status).toBe('running')
      } finally {
        db.close()
      }
    }
  )

  it('hands the owner request to the workstream with the applied pipeline', async () => {
    const { db, engine, scope } = setupEngine()
    const report = vi.spyOn(scope, 'report')
    try {
      await engine.apply('project:p1', {
        scopeId: 'ws_1',
        pipelineId: 'feature',
        operationId: 'with-goal',
        goal: 'Save this day as a text file from the day page'
      })
      expect(report).toHaveBeenCalledWith(
        'project:p1',
        expect.objectContaining({
          kind: 'pipeline-applied',
          summary:
            'Applied pipeline Feature. The owner wants: Save this day as a text file from the day page',
          payload: expect.objectContaining({
            pipelineName: 'Feature',
            firstStage: expect.any(String),
            runId: expect.any(String),
            request: 'Save this day as a text file from the day page'
          })
        })
      )
    } finally {
      db.close()
    }
  })

  it('refuses before reserving a workstream that has no coordinator to do the work', async () => {
    const { db, engine, scope, runs } = setupEngine()
    const get = scope.get.bind(scope)
    vi.spyOn(scope, 'get').mockImplementation(async (projectKey, scopeId) => {
      const fetched = await get(projectKey, scopeId)
      return fetched.found
        ? { ...fetched, snapshot: { ...fetched.snapshot, orchestratorSessionId: null } }
        : fetched
    })
    const acquire = vi.spyOn(scope, 'acquire')
    try {
      await expect(
        engine.apply('project:p1', {
          scopeId: 'ws_1',
          pipelineId: 'feature',
          operationId: 'no-coordinator',
          goal: 'Save this day as a text file from the day page',
          requireCoordinator: true
        })
      ).rejects.toThrow('scope_no_coordinator')
      expect(acquire).not.toHaveBeenCalled()
      expect(runs.getActiveRunByScope('project:p1', 'ws_1')).toBeNull()
      // runs_apply and other callers that don't ask for a coordinator still start.
      expect(
        (
          await engine.apply('project:p1', {
            scopeId: 'ws_1',
            pipelineId: 'feature',
            operationId: 'no-coordinator-tool'
          })
        ).status
      ).toBe('running')
    } finally {
      db.close()
    }
  })

  it('accepts the member keys Workstreams gives worktrees its coordinator attached', () => {
    expect(
      scopeMemberSchema.safeParse({
        memberKey:
          'attached:1:64f3ca8d-2b1e-4c55-9a0f-7d3e1b6c9a21::/Users/owner/quirky/workspaces/workday-digest-service/wrk2-30-save-this-day-as-a-text-file-service',
        workspaceId:
          'worktree:64f3ca8d-2b1e-4c55-9a0f-7d3e1b6c9a21::/Users/owner/quirky/workspaces/workday-digest-service/wrk2-30-save-this-day-as-a-text-file-service',
        hostId: 'local',
        repoId: null,
        label: 'wrk2-30-save-this-day-as-a-text-file-service',
        kind: 'git',
        ownership: 'attached',
        remote: false
      }).success
    ).toBe(true)
  })

  it('keeps reviewer state reads bound to the same run lease as startup', async () => {
    const readWorkspaceState = vi.fn<GateExecutionPorts['readWorkspaceState']>(async () => ({
      state: 'git',
      headOid: 'a'.repeat(40),
      dirty: false,
      dirtyPaths: [],
      branch: 'feature',
      activeSessions: 0
    }))
    const { db, engine, head } = setupEngine({ supportsScopeReads: true, readWorkspaceState })
    try {
      const run = await engine.apply('project:p1', {
        scopeId: 'ws_1',
        pipelineId: 'feature',
        operationId: 'run-read-scope',
        startStageId: 'review'
      })
      await engine.recordVerdict('project:p1', {
        runId: run.runId,
        stageId: 'review',
        memberKey: 'repo-a',
        bySessionId: 'reviewer',
        status: 'pass',
        reviewedHeadOid: head
      })
      const result = await engine.advanceStage('project:p1', {
        runId: run.runId,
        stageId: 'review'
      })
      expect(result.outcome).toBe('passed')
      expect(readWorkspaceState).toHaveBeenCalledTimes(2)
      for (const [query] of readWorkspaceState.mock.calls) {
        expect(query).toEqual({
          projectKey: run.projectKey,
          workspaceId: 'worktree:wt-a',
          hostId: 'local',
          scope: {
            runId: run.runId,
            scopeId: run.scopeId,
            leaseId: run.lease!.leaseId,
            token: run.lease!.token
          }
        })
      }
    } finally {
      db.close()
    }
  })

  it.each(['reviewer-read', 'snapshot-command', 'base-command', 'scope-expired'] as const)(
    'records a refused %s as unavailable and leaves the stage retryable',
    async (path) => {
      const { db, engine, gates, head, scope } = setupEngine({
        supportsScopeReads: true,
        supportsScopeExecution: true
      })
      try {
        const stageId =
          path === 'reviewer-read' ? 'review' : path === 'base-command' ? 'fix' : 'implement'
        const run = await engine.apply('project:p1', {
          scopeId: 'ws_1',
          pipelineId: path === 'base-command' ? 'bug-fix' : 'feature',
          operationId: `refused-${path}`,
          startStageId: path === 'base-command' ? 'reproduce' : stageId
        })
        if (path === 'base-command') {
          const successful = gates.runSnapshot
          const execute = vi.spyOn(gates, 'runSnapshot')
          execute.mockImplementationOnce(async (request) => {
            const result = await successful(request)
            if (result.status !== 'completed') {
              throw new Error('Expected a completed reproduction check')
            }
            return { ...result, exitCode: 1 }
          })
          const reproduced = await engine.advanceStage('project:p1', {
            runId: run.runId,
            stageId: 'reproduce',
            declaredTest: { memberKey: 'repo-a', command: 'pnpm test', testFilePath: 'test.ts' },
            lockedTestContents: 'regression test'
          })
          expect(reproduced.outcome).toBe('passed')
          expect(reproduced.run?.currentStageId).toBe('fix')
        }
        if (path === 'reviewer-read') {
          await engine.recordVerdict('project:p1', {
            runId: run.runId,
            stageId,
            memberKey: 'repo-a',
            bySessionId: 'reviewer',
            status: 'pass',
            reviewedHeadOid: head
          })
          vi.spyOn(gates, 'readWorkspaceState').mockRejectedValueOnce(new Error('scope_denied'))
        } else if (path === 'scope-expired') {
          vi.spyOn(gates, 'runSnapshot').mockRejectedValue(new Error('scope_denied'))
        } else {
          vi.spyOn(gates, 'runSnapshot').mockRejectedValueOnce(new Error('scope_denied'))
        }
        if (path === 'scope-expired') {
          await scope.release('project:p1', {
            operationId: 'expire-gate-lease',
            scopeId: run.scopeId,
            leaseId: run.lease!.leaseId,
            token: run.lease!.token,
            outcome: 'failed'
          })
        }
        const result = await engine.advanceStage('project:p1', { runId: run.runId, stageId })
        expect(result.outcome).toBe(path === 'scope-expired' ? 'check-error' : 'needs-approval')
        expect(result.run?.stages[stageId]?.gateResults.at(-1)).toMatchObject({
          outcome: 'unavailable',
          reason: 'scope_denied'
        })
        expect(result.run?.stages[stageId]?.status).not.toBe('checking-gate')
        await expect(
          engine.advanceStage('project:p1', { runId: run.runId, stageId })
        ).resolves.toBeDefined()
      } finally {
        db.close()
      }
    }
  )

  it.each(['coordinator registers a worktree it made', 'member’s branch changes'])(
    'adopts the same-epoch membership before checking the gate: %s',
    async (evidence) => {
      const { db, engine, library, scope, runs } = setupEngine()
      library.testCommands.save('project:p1', 'r-a', { command: 'pnpm test', cwd: null }, 1)
      try {
        const run = await engine.apply('project:p1', {
          scopeId: 'ws_1',
          pipelineId: 'feature',
          operationId: 'membership-change',
          startStageId: 'implement'
        })
        const get = scope.get.bind(scope)
        vi.spyOn(scope, 'get').mockImplementation(async (projectKey, scopeId) => {
          const fetched = await get(projectKey, scopeId)
          if (fetched.found) {
            fetched.snapshot.membershipRevision += 1
            if (evidence === 'coordinator registers a worktree it made') {
              const member = fetched.snapshot.members[0]
              if (!member) {
                throw new Error('Missing existing worktree')
              }
              fetched.snapshot.members.push({
                ...member,
                memberKey: 'registered-worktree',
                workspaceId: 'worktree:registered',
                label: evidence
              })
            }
          }
          return fetched
        })
        const result = await engine.advanceStage('project:p1', {
          runId: run.runId,
          stageId: 'implement'
        })
        expect(result.outcome).toBe('passed')
        expect(runs.getRun('project:p1', run.runId)?.membershipRevision).toBe(
          run.membershipRevision + 1
        )
      } finally {
        db.close()
      }
    }
  )

  it('discards a gate when membership changes during it, then lets the next advance adopt the new membership', async () => {
    const { db, engine, scope, runs, gates } = setupEngine()
    try {
      const run = await engine.apply('project:p1', {
        scopeId: 'ws_1',
        pipelineId: 'feature',
        operationId: 'in-flight-membership',
        startStageId: 'implement'
      })
      let revision = run.membershipRevision
      const get = scope.get.bind(scope)
      vi.spyOn(scope, 'get').mockImplementation(async (projectKey, scopeId) => {
        const fetched = await get(projectKey, scopeId)
        if (fetched.found) {
          fetched.snapshot.membershipRevision = revision
        }
        return fetched
      })
      const execute = gates.runSnapshot.bind(gates)
      vi.spyOn(gates, 'runSnapshot').mockImplementationOnce(async (input) => {
        const result = await execute(input)
        revision += 1
        return result
      })
      expect(
        (await engine.advanceStage('project:p1', { runId: run.runId, stageId: 'implement' }))
          .outcome
      ).toBe('stale-discarded')
      expect(runs.getRun('project:p1', run.runId)?.stages.implement?.status).toBe('open')
      expect(
        (await engine.advanceStage('project:p1', { runId: run.runId, stageId: 'implement' }))
          .outcome
      ).toBe('passed')
    } finally {
      db.close()
    }
  })

  it('does not adopt a membership revision from a reopened lifecycle epoch', async () => {
    const { db, engine, ws } = setupEngine()
    try {
      const run = await engine.apply('project:p1', {
        scopeId: 'ws_1',
        pipelineId: 'feature',
        operationId: 'reopened-membership',
        startStageId: 'implement'
      })
      ws.closeScope(run.scopeId)
      ws.reopenScope(run.scopeId)
      expect(
        (await engine.advanceStage('project:p1', { runId: run.runId, stageId: 'implement' }))
          .outcome
      ).toBe('stale-discarded')
    } finally {
      db.close()
    }
  })

  it('#1010: discards stale check result when source workspace changes concurrently', async () => {
    const { db, engine, head } = setupEngine({
      async runSnapshot() {
        return {
          status: 'completed',
          exitCode: 0,
          timedOut: false,
          stdout: 'passed on stale tree',
          stderr: '',
          headBefore: head,
          headAfter: head,
          sourceChanged: true,
          durationMs: 25
        }
      }
    })
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-1010',
      startStageId: 'implement'
    })
    const adv = await engine.advanceStage('project:p1', {
      runId: run.runId,
      stageId: 'implement'
    })
    expect(adv.outcome).toBe('check-error')
    expect(adv.run?.currentStageId).toBe('implement')
    expect(adv.run?.stages.implement?.gateResults.at(-1)?.reason).toBe('member_changed')
    db.close()
  })

  it('#1011: refuses to pass Bug Fix Reproduce without a declared test or with zero members', async () => {
    const { db, engine, ws } = setupEngine()
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'bug-fix',
      operationId: 'op-1011'
    })
    // Missing declared reproduction test fails before dispatch.
    const missingDecl = await engine.advanceStage('project:p1', {
      runId: run.runId,
      stageId: 'reproduce'
    })
    expect(missingDecl.outcome).toBe('failed')
    expect(missingDecl.run?.stages.reproduce?.gateResults[0]?.reason).toBe('missing_declared_test')

    // Zero expected members cannot silently pass a required stage.
    ws.seedScope({ scopeId: 'ws_empty', projectKey: 'project:p1', members: [] })
    const emptyRun = await engine.apply('project:p1', {
      scopeId: 'ws_empty',
      pipelineId: 'feature',
      operationId: 'op-1011-empty',
      startStageId: 'review'
    })
    const emptyAdv = await engine.advanceStage('project:p1', {
      runId: emptyRun.runId,
      stageId: 'review'
    })
    expect(emptyAdv.outcome).toBe('failed')
    db.close()
  })

  it('#1012: rejects stale gate completion after same-ID pipeline switch using controlled promises', async () => {
    const gateGate = Promise.withResolvers<void>()
    const gateStarted = Promise.withResolvers<void>()
    const head = 'a'.repeat(40)
    const { db, engine, runs } = setupEngine({
      async runSnapshot() {
        gateStarted.resolve()
        await gateGate.promise
        return {
          status: 'completed',
          exitCode: 0,
          timedOut: false,
          stdout: 'passed',
          stderr: '',
          headBefore: head,
          headAfter: head,
          sourceChanged: false,
          durationMs: 10
        }
      }
    })

    const original = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-orig',
      startStageId: 'implement'
    })
    const pendingAdvance = engine.advanceStage('project:p1', {
      runId: original.runId,
      stageId: 'implement'
    })
    await gateStarted.promise

    // Switch to another pipeline with the exact same stage ID while original check is in flight.
    const replacement = await engine.switchPipeline('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-switch',
      startStageId: 'implement'
    })
    expect(replacement.runId).not.toBe(original.runId)

    // Now release the stale check — it must be discarded and leave replacement untouched.
    gateGate.resolve()
    const staleResult = await pendingAdvance
    expect(staleResult.outcome).toBe('stale-discarded')

    const freshReplacement = runs.getRun('project:p1', replacement.runId)!
    expect(freshReplacement.status).toBe('running')
    expect(freshReplacement.currentStageId).toBe('implement')
    expect(freshReplacement.stages.implement?.status).toBe('open')
    db.close()
  })

  it('#1013: blocks reviewer gate on null HEAD, dirty tree, unreadable Git, or author-tainted reviewer', async () => {
    let gitState: Awaited<ReturnType<GateExecutionPorts['readWorkspaceState']>> = {
      state: 'git',
      headOid: null,
      dirty: false,
      dirtyPaths: [],
      branch: 'main',
      activeSessions: 0
    }
    const { db, engine, head } = setupEngine({
      readWorkspaceState: async () => gitState
    })
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-1013',
      startStageId: 'review'
    })
    await engine.recordVerdict('project:p1', {
      runId: run.runId,
      stageId: 'review',
      memberKey: 'repo-a',
      bySessionId: 'reviewer-1',
      status: 'pass',
      reviewedHeadOid: head
    })

    // Null HEAD degrades to explicit approval, never passes automatically.
    const nullHead = await engine.advanceStage('project:p1', {
      runId: run.runId,
      stageId: 'review'
    })
    expect(nullHead.outcome).toBe('needs-approval')
    expect(nullHead.run?.stages.review?.gateResults.at(-1)?.outcome).toBe('unavailable')

    // Dirty workspace fails reviewer verification.
    const run2 = await engine.switchPipeline('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-1013-dirty',
      startStageId: 'review'
    })
    await engine.recordVerdict('project:p1', {
      runId: run2.runId,
      stageId: 'review',
      memberKey: 'repo-a',
      bySessionId: 'reviewer-2',
      status: 'pass',
      reviewedHeadOid: head
    })
    gitState = {
      state: 'git',
      headOid: head,
      dirty: true,
      dirtyPaths: ['src/app.ts'],
      branch: 'main',
      activeSessions: 0
    }
    const dirtyRes = await engine.advanceStage('project:p1', {
      runId: run2.runId,
      stageId: 'review'
    })
    expect(dirtyRes.outcome).toBe('failed')
    expect(dirtyRes.run?.stages.review?.gateResults.at(-1)?.reason).toBe('workspace_dirty')

    // Clean matching HEAD passes independent reviewer gate.
    gitState = {
      state: 'git',
      headOid: head,
      dirty: false,
      dirtyPaths: [],
      branch: 'main',
      activeSessions: 0
    }
    const cleanRes = await engine.advanceStage('project:p1', {
      runId: run2.runId,
      stageId: 'review'
    })
    expect(cleanRes.outcome).toBe('passed')
    expect(cleanRes.run?.currentStageId).toBe('draft-pr')
    db.close()
  })

  it('pins active run definition snapshot across mid-run edits and enforces required-stage liaison exemption', async () => {
    const { db, engine, library, ws, runs } = setupEngine()
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-pin',
      startStageId: 'discovery'
    })
    // Edit definition mid-run.
    const current = library.get('project:p1', 'feature')!
    library.saveDefinition('project:p1', {
      definition: { ...current.definition!, name: 'Renamed Feature Mid-Run' },
      expectedRevision: current.revision,
      actor: 'owner'
    })
    const loaded = runs.getRun('project:p1', run.runId)!
    expect(loaded.definitionRevision).toBe(1)
    expect(loaded.definition.name).toBe('Feature')

    // Advance approval stage -> files decision; owner settles -> moves to tech-spec.
    const adv = await engine.advanceStage('project:p1', {
      runId: run.runId,
      stageId: 'discovery'
    })
    expect(adv.outcome).toBe('needs-approval')
    const decId = adv.run!.stages.discovery!.decisions[0]!.decisionId
    ws.settleDecision({
      scopeId: 'ws_1',
      decisionId: decId,
      optionId: 'approve',
      text: null,
      settledBy: 'owner'
    })
    const changes = await createFakeScopePort(ws).changes('project:p1', { scopeId: 'ws_1' })
    expect(await engine.handleScopeEvent('project:p1', changes.events.at(-1)!)).toBe(true)
    expect(runs.getRun('project:p1', run.runId)!.currentStageId).toBe('tech-spec')
    db.close()
  })

  it('keeps a running pipeline on its own version and starts the next one on the restored version', async () => {
    const { db, engine, library, ws } = setupEngine()
    ws.seedScope({ scopeId: 'ws_2', projectKey: 'project:p1', members: [] })
    const original = library.get('project:p1', 'feature')!
    const edited = library.saveYaml('project:p1', {
      id: 'feature',
      rawYaml: original.rawYaml.replace('name: Feature', 'name: Edited'),
      expectedRevision: 1,
      actor: 'owner'
    })
    const start = (scopeId: string) =>
      engine.apply('project:p1', { scopeId, pipelineId: 'feature', operationId: `run-${scopeId}` })
    const running = await start('ws_1')
    library.restoreRevision('project:p1', {
      id: 'feature',
      targetRevision: 1,
      expectedRevision: 2,
      actor: 'owner'
    })

    const next = await start('ws_2')
    expect(next).toMatchObject({ definitionRevision: 3, definitionDigest: original.digest })
    const restarted = new PipelineRunStore(db).getRun('project:p1', running.runId)!
    expect(restarted).toMatchObject({ definitionRevision: 2, definitionDigest: edited.digest })
    expect([restarted.definition.name, next.definition.name]).toEqual(['Edited', 'Feature'])
    db.close()
  })

  // the owner approved "Discovery: stage-approval / Stage requires explicit owner approval." blind
  it('files a Discovery approval that says what the stage did and what a yes starts', async () => {
    const { db, engine, scope } = setupEngine()
    const filed = vi.spyOn(scope, 'requestDecision')
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-card',
      startStageId: 'discovery'
    })
    const adv = await engine.advanceStage('project:p1', {
      runId: run.runId,
      stageId: 'discovery',
      handoffNote: 'Discovery design is in logic.md. No code yet.'
    })
    expect(adv.outcome).toBe('needs-approval')
    const request = filed.mock.lastCall?.[1]
    expect(request?.title).toBe('Discovery is waiting for your approval')
    expect(request?.body).toBe(
      [
        'What Discovery was asked to do: Explore requirements and design with the user and write logic.md.',
        'What it reported: Discovery design is in logic.md. No code yet.',
        'If you approve, Tech spec starts next, then Implement, Simplify, Review and Draft PR.',
        'Send back keeps it in Discovery.'
      ].join('\n')
    )
    expect(request?.body).not.toContain('Stage requires explicit owner approval')
    db.close()
  })

  it('says so on the approval card when the stage left no summary', async () => {
    const { db, engine, scope } = setupEngine()
    const filed = vi.spyOn(scope, 'requestDecision')
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-card-bare',
      startStageId: 'discovery'
    })
    await engine.advanceStage('project:p1', { runId: run.runId, stageId: 'discovery' })
    expect(filed.mock.lastCall?.[1].body).toContain(
      'Its agent left no summary, so open the workstream to see what it did.'
    )
    db.close()
  })

  it('does not repeat the earlier report on the card after a send-back', async () => {
    const { db, engine, scope, ws } = setupEngine()
    const filed = vi.spyOn(scope, 'requestDecision')
    const run = await engine.apply('project:p1', {
      scopeId: 'ws_1',
      pipelineId: 'feature',
      operationId: 'op-card-resend',
      startStageId: 'discovery'
    })
    const first = await engine.advanceStage('project:p1', {
      runId: run.runId,
      stageId: 'discovery',
      handoffNote: 'Discovery design is in logic.md. No code yet.'
    })
    ws.settleDecision({
      scopeId: 'ws_1',
      decisionId: first.run!.stages.discovery!.decisions[0]!.decisionId,
      optionId: 'send-back',
      text: null,
      settledBy: 'owner'
    })
    const changes = await createFakeScopePort(ws).changes('project:p1', { scopeId: 'ws_1' })
    expect(await engine.handleScopeEvent('project:p1', changes.events.at(-1)!)).toBe(true)

    const second = await engine.advanceStage('project:p1', {
      runId: run.runId,
      stageId: 'discovery'
    })
    expect(second.outcome).toBe('needs-approval')
    const body = filed.mock.lastCall?.[1].body
    expect(body).toContain('Its agent left no summary, so open the workstream to see what it did.')
    expect(body).not.toContain('Discovery design is in logic.md')
    db.close()
  })
})

describe('PipelineEngine reviewer verdicts recorded through stage_verdict', () => {
  const gitMember = (memberKey: string) =>
    scopeMemberSchema.parse({
      memberKey,
      workspaceId: `worktree:${memberKey}`,
      hostId: 'local',
      repoId: memberKey,
      label: memberKey,
      kind: 'git',
      ownership: 'owned',
      remote: false
    })

  it('records one fail for both workspaces, and files the no-progress card only when the same fail comes again', async () => {
    const { db, engine, runs, ws } = setupEngine()
    ws.seedScope({
      scopeId: 'ws_two',
      projectKey: 'project:p1',
      members: [gitMember('workday-digest-service'), gitMember('workday-digest-web')]
    })
    try {
      const run = await engine.apply('project:p1', {
        scopeId: 'ws_two',
        pipelineId: 'feature',
        operationId: 'op-two-workspaces',
        startStageId: 'review'
      })
      const fail = {
        runId: run.runId,
        stageId: 'review',
        bySessionId: 'tool:agent',
        status: 'fail' as const,
        summary: 'The week goal is not cleared when the week ends.',
        findingKeys: ['week-goal-not-cleared']
      }
      const first = await engine.recordReviewerVerdict('project:p1', fail)
      expect(first).toEqual({
        recordedFor: ['workday-digest-service', 'workday-digest-web'],
        roundEnded: false,
        decisionId: null
      })
      const afterFirst = runs.getRun('project:p1', run.runId)!.stages.review!
      expect(afterFirst.verdicts.map((verdict) => verdict.memberKey)).toEqual([
        'workday-digest-service',
        'workday-digest-web'
      ])
      expect(afterFirst.decisions).toEqual([])

      const repeated = await engine.recordReviewerVerdict('project:p1', fail)
      expect(repeated.roundEnded).toBe(true)
      expect(repeated.decisionId).not.toBeNull()
      expect(runs.getRun('project:p1', run.runId)!.stages.review!.decisions).toHaveLength(1)
    } finally {
      db.close()
    }
  })

  it('refuses a verdict while the gate is being checked, then accepts it once the check is done', async () => {
    let releaseRead: () => void = () => {}
    let readHeld: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      readHeld = resolve
    })
    let holdNextRead = false
    const head = 'a'.repeat(40)
    const { db, engine } = setupEngine({
      async readWorkspaceState() {
        if (holdNextRead) {
          holdNextRead = false
          readHeld()
          await new Promise<void>((resolve) => {
            releaseRead = resolve
          })
          return {
            state: 'git',
            headOid: head,
            dirty: true,
            dirtyPaths: ['docs/tech.md'],
            branch: 'feat/test',
            activeSessions: 1
          }
        }
        return {
          state: 'git',
          headOid: head,
          dirty: false,
          dirtyPaths: [],
          branch: 'feat/test',
          activeSessions: 0
        }
      }
    })
    try {
      const run = await engine.apply('project:p1', {
        scopeId: 'ws_1',
        pipelineId: 'feature',
        operationId: 'op-verdict-mid-check',
        startStageId: 'review'
      })
      const pass = {
        runId: run.runId,
        stageId: 'review',
        bySessionId: 'tool:agent',
        status: 'pass' as const,
        summary: 'Reviewed the diff: no bugs found.'
      }
      await engine.recordReviewerVerdict('project:p1', pass)
      holdNextRead = true
      const advancing = engine.advanceStage('project:p1', { runId: run.runId, stageId: 'review' })
      await held
      await expect(engine.recordReviewerVerdict('project:p1', pass)).rejects.toThrow(
        'stage_gate_in_progress'
      )
      releaseRead()
      expect((await advancing).outcome).toBe('failed')

      await engine.recordReviewerVerdict('project:p1', pass)
      const advanced = await engine.advanceStage('project:p1', {
        runId: run.runId,
        stageId: 'review'
      })
      expect(advanced.outcome).toBe('passed')
      expect(advanced.run?.currentStageId).toBe('draft-pr')
    } finally {
      db.close()
    }
  })

  it('records a locked test on the host of the project that holds it', async () => {
    const { db, engine, scope } = setupEngine({
      async runSnapshot() {
        return {
          status: 'completed',
          exitCode: 1,
          timedOut: false,
          stdout: '1 test failed',
          stderr: '',
          headBefore: 'a'.repeat(40),
          headAfter: 'a'.repeat(40),
          sourceChanged: false,
          durationMs: 20
        }
      }
    })
    try {
      const { runId } = await engine.apply('project:p1', {
        scopeId: 'ws_1',
        pipelineId: 'bug-fix',
        operationId: 'op-locked-test-host'
      })
      const fetched = await scope.get('project:p1', 'ws_1')
      if (!fetched.found) {
        throw new Error('Expected the seeded workstream')
      }
      const [first] = fetched.snapshot.members
      vi.spyOn(scope, 'get').mockResolvedValue({
        ...fetched,
        snapshot: {
          ...fetched.snapshot,
          members: [
            first!,
            { ...first!, memberKey: 'repo-b', workspaceId: 'worktree:wt-b', hostId: 'ssh:build' }
          ]
        }
      })
      const reproduced = await engine.advanceStage('project:p1', {
        runId,
        stageId: 'reproduce',
        declaredTest: { memberKey: 'repo-b', command: 'sh repro.sh', testFilePath: 'repro.sh' },
        lockedTestContents: 'exit 1\n'
      })
      expect(reproduced.outcome).toBe('passed')
      expect(reproduced.run?.stages.fix?.lockedTest).toMatchObject({
        memberKey: 'repo-b',
        hostId: 'ssh:build'
      })
    } finally {
      db.close()
    }
  })

  it('checks a stage again after the scope read that follows its gate failed', async () => {
    const { db, engine, runs, scope, gates } = setupEngine()
    try {
      const { runId } = await engine.apply('project:p1', {
        scopeId: 'ws_1',
        pipelineId: 'bug-fix',
        operationId: 'op-scope-read-lost'
      })
      const hand = {
        runId,
        stageId: 'reproduce',
        declaredTest: { memberKey: 'repo-a', command: 'sh repro.sh', testFilePath: 'repro.sh' },
        lockedTestContents: 'exit 1\n'
      }
      const runSnapshot = gates.runSnapshot.bind(gates)
      vi.spyOn(gates, 'runSnapshot').mockImplementationOnce(async (request) => {
        vi.spyOn(scope, 'get').mockRejectedValueOnce(new Error('stale_generation'))
        return runSnapshot(request)
      })
      await expect(engine.advanceStage('project:p1', hand)).rejects.toThrow('stale_generation')
      expect(runs.getRun('project:p1', runId)?.stages.reproduce).toMatchObject({
        status: 'open',
        attempts: 0
      })
      expect((await engine.advanceStage('project:p1', hand)).outcome).toBe('failed')
    } finally {
      db.close()
    }
  })

  it('checks again when a restart interrupted the check, but not while one is running', async () => {
    const { db, engine, runs, gates } = setupEngine()
    try {
      const run = await engine.apply('project:p1', {
        scopeId: 'ws_1',
        pipelineId: 'bug-fix',
        operationId: 'op-check-interrupted'
      })
      run.stages.reproduce!.status = 'checking-gate'
      runs.commitRun(run)
      const hand = {
        runId: run.runId,
        stageId: 'reproduce',
        declaredTest: { memberKey: 'repo-a', command: 'sh repro.sh', testFilePath: 'repro.sh' },
        lockedTestContents: 'exit 1\n'
      }
      const runSnapshot = gates.runSnapshot.bind(gates)
      vi.spyOn(gates, 'runSnapshot').mockImplementationOnce(async (request) => {
        await expect(engine.advanceStage('project:p1', hand)).rejects.toThrow(
          'stage_gate_in_progress'
        )
        return runSnapshot(request)
      })
      expect((await engine.advanceStage('project:p1', hand)).outcome).toBe('failed')
      expect(gates.runSnapshot).toHaveBeenCalledOnce()
    } finally {
      db.close()
    }
  })
})
