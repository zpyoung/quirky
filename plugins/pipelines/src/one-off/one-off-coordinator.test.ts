import { describe, expect, it, vi } from 'vitest'
import { FakeWorkstreamsProvider } from '../contracts/fake-workstreams-provider'
import type { GateExecutionPorts } from '../gates/gate-evaluator'
import { DefinitionLibrary } from '../library/definition-library'
import { PipelinesDb } from '../store/pipelines-db'
import { PipelineEngine } from '../engine/pipeline-engine'
import { PipelineRunStore } from '../engine/run-store'
import { createFakeScopePort } from '../engine/scope-port'
import { findingName, type ReportedFinding } from '../replay/reported-findings'
import { OneOffCoordinator } from './one-off-coordinator'
import { RunRecoveryGuard } from '../engine/run-recovery-guard'
import { resumeWaitingStages } from '../engine/waiting-stage-resume'

function setupOneOff(customGates?: Partial<GateExecutionPorts>) {
  const db = new PipelinesDb(':memory:', { inMemory: true })
  const library = new DefinitionLibrary(db, { persistFiles: false })
  const runs = new PipelineRunStore(db)
  const ws = new FakeWorkstreamsProvider({ nowMs: () => 1_700_000_000_000 })
  const scope = createFakeScopePort(ws)
  const head = 'b'.repeat(40)
  const gates: GateExecutionPorts = {
    async readWorkspaceState(q) {
      if (q.workspaceId.startsWith('folder:')) {
        return { state: 'folder', activeSessions: 1 }
      }
      return {
        state: 'git',
        headOid: head,
        dirty: true,
        dirtyPaths: ['README.md'],
        branch: 'feat/oneoff',
        activeSessions: 2
      }
    },
    async runSnapshot() {
      return {
        status: 'completed',
        exitCode: 0,
        timedOut: false,
        stdout: 'ok',
        stderr: '',
        headBefore: head,
        headAfter: head,
        sourceChanged: false,
        durationMs: 15
      }
    },
    ...customGates
  }
  const engine = new PipelineEngine({ runs, library, scope, gates, nowMs: () => 1_700_000_000_000 })
  const coordinator = new OneOffCoordinator({
    runs,
    library,
    engine,
    scope,
    gates,
    nowMs: () => 1_700_000_000_000
  })
  return { db, library, runs, ws, scope, engine, coordinator }
}

describe('OneOffCoordinator lifecycle and isolation invariants', () => {
  it('resolves a later stage from the host catalog and binds its skill, model and effort', async () => {
    const { db, library, runs, scope } = setupOneOff()
    try {
      const readCatalog = vi.fn(async () => ({
        agents: [
          {
            agent: 'codex',
            defaultModel: 'gpt-5.4',
            isStructuredNativeChat: true,
            skills: ['review-work']
          }
        ],
        skills: ['review-work'],
        canContinue: true
      }))
      const gates: GateExecutionPorts = {
        readWorkspaceState: async () => ({ state: 'folder', activeSessions: 0 }),
        runSnapshot: async () => {
          throw new Error('Unexpected command')
        }
      }
      const engine = new PipelineEngine({ runs, library, scope, gates, readCatalog })
      const coordinator = new OneOffCoordinator({ runs, library, scope, gates, engine })
      const startWorker = vi.spyOn(scope, 'startWorker')
      const def = library.create('project:p1', {
        id: 'verify',
        starter: 'blank',
        actor: 'owner'
      }).definition!
      const stage = def.stages[0]!
      library.saveDefinition('project:p1', {
        actor: 'owner',
        expectedRevision: 1,
        definition: {
          ...def,
          stages: [
            stage,
            {
              ...stage,
              id: 'review',
              name: 'Review',
              skill: 'review-work',
              cast: {
                primary: { kind: 'agent', agent: 'unavailable' },
                fallbacks: [{ kind: 'agent', agent: 'codex', effort: 'high' }]
              }
            }
          ]
        }
      })
      const input = {
        workspaceId: 'folder:example',
        workspaceLabel: 'Example',
        pipelineId: 'verify',
        goal: 'Review',
        startedBy: 'user' as const,
        operationId: 'start-later',
        startStageId: 'review'
      }
      const started = await coordinator.start('project:p1', input)
      expect(started).toMatchObject({
        status: 'started',
        run: { currentStageId: 'review', stages: { work: { status: 'skipped' } } }
      })
      expect(readCatalog).toHaveBeenCalledWith('project:p1', input.workspaceId, 'review-work')
      expect(startWorker.mock.calls[0]?.[1]).toMatchObject({
        agent: 'codex',
        model: 'gpt-5.4',
        effort: 'high',
        skill: 'review-work',
        prompt: expect.stringContaining('review-work')
      })
      expect(
        await coordinator.start('project:p1', { ...input, startStageId: 'work' })
      ).toMatchObject({
        status: 'refused',
        code: 'operation_input_changed'
      })
    } finally {
      db.close()
    }
  })

  it('refuses a failed pre-run check, releases its scope, and permits a fresh start', async () => {
    let disconnected = true
    const { db, coordinator, runs, scope } = setupOneOff({
      async readWorkspaceState() {
        if (disconnected) {
          throw new Error('connection lost')
        }
        return {
          state: 'git',
          headOid: 'b'.repeat(40),
          dirty: false,
          dirtyPaths: [],
          branch: 'feat/oneoff',
          activeSessions: 0
        }
      }
    })
    try {
      const release = vi.spyOn(scope, 'release')
      const input = {
        operationId: 'op-check-failed',
        workspaceId: 'worktree:wt-1',
        workspaceLabel: 'feat/oneoff',
        pipelineId: 'feature',
        goal: 'Fix search',
        startedBy: 'plugin' as const
      }

      const refused = await coordinator.start('project:p1', input)

      expect(refused).toMatchObject({ status: 'refused', code: 'one_off_start_failed' })
      expect(runs.getReceipt('project:p1', input.operationId, 'oneoff.start')?.result).toEqual(
        refused
      )
      expect(runs.getActiveOneOffByWorkspace('project:p1', input.workspaceId)).toBeNull()
      const released = release.mock.results[0]
      expect(released?.type).toBe('return')
      if (released?.type === 'return') {
        expect(await released.value).toMatchObject({ status: 'released' })
      }
      disconnected = false
      expect(await coordinator.start('project:p1', input)).toEqual(refused)
      expect(
        (await coordinator.start('project:p1', { ...input, operationId: 'op-check-retry' })).status
      ).toBe('started')
    } finally {
      db.close()
    }
  })

  it('keeps a lost acquisition reply uncertain so replay can recover the same scope', async () => {
    const { db, coordinator, ws, runs } = setupOneOff()
    try {
      ws.faults.failNextAcquireWithTimeout = true
      const input = {
        operationId: 'op-lost-acquire',
        workspaceId: 'worktree:wt-1',
        workspaceLabel: 'feat/oneoff',
        pipelineId: 'feature',
        goal: 'Fix search',
        startedBy: 'plugin' as const
      }

      await expect(coordinator.start('project:p1', input)).rejects.toThrow(
        'simulated_timeout_after_commit'
      )
      expect(runs.getReceipt('project:p1', input.operationId, 'oneoff.start')).toBeNull()
      expect((await coordinator.start('project:p1', input)).status).toBe('started')
    } finally {
      db.close()
    }
  })

  it('keeps failed scope cleanup uncertain instead of issuing a false terminal refusal', async () => {
    const { db, coordinator, scope, runs } = setupOneOff({
      async readWorkspaceState() {
        throw new Error('connection lost')
      }
    })
    try {
      vi.spyOn(scope, 'release').mockRejectedValueOnce(new Error('rollback reply lost'))
      const input = {
        operationId: 'op-rollback-failed',
        workspaceId: 'worktree:wt-1',
        workspaceLabel: 'feat/oneoff',
        pipelineId: 'feature',
        goal: 'Fix search',
        startedBy: 'plugin' as const
      }

      await expect(coordinator.start('project:p1', input)).rejects.toThrow('rollback reply lost')
      expect(runs.getReceipt('project:p1', input.operationId, 'oneoff.start')).toBeNull()
    } finally {
      db.close()
    }
  })

  it('keeps a persisted run and its lease when reporting the start fails', async () => {
    const { db, coordinator, scope, runs } = setupOneOff()
    try {
      vi.spyOn(scope, 'report').mockRejectedValueOnce(new Error('reply lost'))
      const release = vi.spyOn(scope, 'release')
      const input = {
        operationId: 'op-report-failed',
        workspaceId: 'worktree:wt-1',
        workspaceLabel: 'feat/oneoff',
        pipelineId: 'feature',
        goal: 'Fix search',
        startedBy: 'plugin' as const
      }

      const started = await coordinator.start('project:p1', input)

      expect(started.status).toBe('started')
      if (started.status !== 'started') {
        throw new Error('Expected the persisted run')
      }
      expect(runs.getReceipt('project:p1', input.operationId, 'oneoff.start')?.result).toEqual({
        status: 'started',
        runId: started.run.runId
      })
      expect(runs.getActiveOneOffByWorkspace('project:p1', input.workspaceId)?.runId).toBe(
        started.run.runId
      )
      expect(release).not.toHaveBeenCalled()
      expect(await scope.get('project:p1', started.run.scopeId)).toMatchObject({
        found: true,
        snapshot: { active: true }
      })
      expect(await coordinator.start('project:p1', input)).toEqual(started)
    } finally {
      db.close()
    }
  })

  it('recovers a saved run even when the apply receipt could not be written', async () => {
    const { db, coordinator, scope, runs } = setupOneOff()
    try {
      db.db.exec(`CREATE TEMP TRIGGER fail_apply_receipt BEFORE INSERT ON effect_receipts
        WHEN NEW.kind = 'engine.apply' BEGIN SELECT RAISE(FAIL, 'receipt write failed'); END`)
      const release = vi.spyOn(scope, 'release')
      const input = {
        operationId: 'op-apply-receipt-failed',
        workspaceId: 'worktree:wt-1',
        workspaceLabel: 'feat/oneoff',
        pipelineId: 'feature',
        goal: 'Fix search',
        startedBy: 'plugin' as const
      }

      const started = await coordinator.start('project:p1', input)

      expect(started.status).toBe('started')
      if (started.status !== 'started') {
        throw new Error('Expected the persisted run')
      }
      expect(runs.getReceipt('project:p1', input.operationId, 'oneoff.start')?.result).toEqual({
        status: 'started',
        runId: started.run.runId
      })
      expect(release).not.toHaveBeenCalled()
      expect(await coordinator.start('project:p1', input)).toEqual(started)
    } finally {
      db.close()
    }
  })

  it.each([false, true])(
    'recovers a lost start receipt after the run ended, with apply receipt also lost: %s',
    async (loseApplyReceipt) => {
      const { db, coordinator, scope, runs } = setupOneOff()
      try {
        db.db.exec(`CREATE TEMP TRIGGER fail_start_receipt BEFORE INSERT ON effect_receipts
        WHEN NEW.kind = 'oneoff.start' ${loseApplyReceipt ? "OR NEW.kind = 'engine.apply'" : ''}
        BEGIN SELECT RAISE(FAIL, 'receipt write failed'); END`)
        const acquire = vi.spyOn(scope, 'acquire')
        const input = {
          operationId: 'op-start-receipt-failed',
          workspaceId: 'worktree:wt-1',
          workspaceLabel: 'feat/oneoff',
          pipelineId: 'feature',
          goal: 'Fix search',
          startedBy: 'plugin' as const
        }

        await expect(coordinator.start('project:p1', input)).rejects.toThrow('receipt write failed')
        const run = runs.getActiveOneOffByWorkspace('project:p1', input.workspaceId)
        if (!run) {
          throw new Error('Expected the persisted run')
        }
        await coordinator.stop('project:p1', run.runId)
        db.db.exec('DROP TRIGGER fail_start_receipt')
        const recovered = await coordinator.start('project:p1', input)

        expect(recovered).toMatchObject({
          status: 'started',
          run: { runId: run.runId, status: 'stopped' }
        })
        expect(acquire).toHaveBeenCalledTimes(1)
        expect(await coordinator.start('project:p1', input)).toEqual(recovered)
      } finally {
        db.close()
      }
    }
  )

  it("starts an agent on Discovery with the owner's request when a one-off Feature run starts from an issue", async () => {
    const { db, coordinator, runs, scope } = setupOneOff()
    const startWorker = vi.spyOn(scope, 'startWorker')
    // the owner's own issue text from the round-16 report: the title alone reached nobody.
    const goal = 'WRK5-7 Save a whole chat as a Markdown file\n\nIf I already have this, stop.'
    const started = await coordinator.start('project:p1', {
      operationId: 'op-issue-start',
      workspaceId: 'worktree:wt-issue',
      workspaceLabel: 'wrk5-7-save-chat-markdown',
      pipelineId: 'feature',
      goal,
      startedBy: 'plugin',
      trackerRef: { kind: 'issue', id: 'WRK5-7' }
    })
    expect(started.status).toBe('started')
    if (started.status !== 'started') {
      return
    }
    expect(startWorker).toHaveBeenCalledTimes(1)
    const request = startWorker.mock.calls[0]![1]
    expect(request).toMatchObject({ role: 'work', agent: 'claude', interactive: true })
    expect(request.prompt).toContain('Explore requirements and design with the user')
    expect(request.prompt).toContain('If I already have this, stop.')
    expect(request.prompt).toContain('quirky plugin call quirky.pipelines stage_advance')
    expect(request.prompt).toContain(`"runId":"${started.run.runId}","stageId":"discovery"`)

    const saved = runs.getRun('project:p1', started.run.runId)!
    expect(saved.currentStageId).toBe('discovery')
    expect(saved.stages.discovery!.sessions).toMatchObject([
      { role: 'work', agent: 'claude', outcome: 'running' }
    ])
    expect(started.run.stages.discovery!.sessions).toHaveLength(1)

    // replaying the same start must not put a second agent on the stage.
    await coordinator.start('project:p1', {
      operationId: 'op-issue-start',
      workspaceId: 'worktree:wt-issue',
      workspaceLabel: 'wrk5-7-save-chat-markdown',
      pipelineId: 'feature',
      goal,
      startedBy: 'plugin',
      trackerRef: { kind: 'issue', id: 'WRK5-7' }
    })
    expect(startWorker).toHaveBeenCalledTimes(1)
    db.close()
  })

  it('tells the Reproduce agent how to declare its test when it hands over', async () => {
    const { db, coordinator, scope } = setupOneOff()
    const startWorker = vi.spyOn(scope, 'startWorker')
    const started = await coordinator.start('project:p1', {
      operationId: 'op-bug-start',
      workspaceId: 'worktree:wt-bug',
      workspaceLabel: 'wrong-total',
      pipelineId: 'bug-fix',
      goal: 'The cart total is wrong',
      startedBy: 'user'
    })
    expect(started.status).toBe('started')
    expect(startWorker.mock.lastCall![1].prompt).toMatch(/--input '\{.*"testCommand":.*"testFile":/)
    db.close()
  })

  it('stops the run and says why when Claude cannot start on Discovery', async () => {
    const { db, coordinator, runs, scope } = setupOneOff()
    const release = vi.spyOn(scope, 'release')
    vi.spyOn(scope, 'startWorker').mockResolvedValueOnce({
      status: 'refused',
      operationId: 'refused-launch',
      code: 'scope_denied',
      reason: 'Claude is turned off in Settings.'
    })
    const input = {
      operationId: 'op-claude-off',
      workspaceId: 'worktree:wt-claude-off',
      workspaceLabel: 'wrk5-7-save-chat-markdown',
      pipelineId: 'feature',
      goal: 'WRK5-7 Save a whole chat as a Markdown file',
      startedBy: 'plugin' as const
    }
    const refused = await coordinator.start('project:p1', input)
    expect(refused).toEqual({
      status: 'refused',
      code: 'one_off_stage_agent_refused',
      reason:
        'The agent could not start on Discovery: Claude is turned off in Settings. The run was stopped, so start it again once that is fixed.'
    })
    expect(release).toHaveBeenCalled()
    expect(runs.getActiveOneOffByWorkspace('project:p1', 'worktree:wt-claude-off')).toBeNull()
    expect(await coordinator.start('project:p1', input)).toEqual(refused)
    db.close()
  })

  it('surfaces dirty-tree and live-agent warnings, blocks folder git-only pipelines, and prevents duplicate starts', async () => {
    const { db, coordinator, ws } = setupOneOff()

    const pre = await coordinator.preflight('project:p1', { workspaceId: 'worktree:wt-1' })
    expect(pre.dirtyFiles).toEqual(['README.md'])
    expect(pre.liveAgentSessions).toBe(2)
    expect(pre.warnings).toHaveLength(2)

    const folderPre = await coordinator.preflight('folder:f1', { workspaceId: 'folder:f1' })
    expect(folderPre.pipelines.find((p) => p.id === 'bug-fix')?.blockedReason).toBe('needs-git')

    const started = await coordinator.start('project:p1', {
      operationId: 'op-oo-1',
      workspaceId: 'worktree:wt-1',
      workspaceLabel: 'feat/oneoff',
      pipelineId: 'feature',
      goal: 'Ship login fix',
      startedBy: 'user'
    })
    expect(started.status).toBe('started')
    if (started.status !== 'started') {
      return
    }
    // Temporary restricted scope never appears in normal Workstream lists.
    expect(ws.listNormalWorkstreamIds()).toEqual([])

    // Duplicate start on same workspace is refused.
    const dup = await coordinator.start('project:p1', {
      operationId: 'op-oo-dup',
      workspaceId: 'worktree:wt-1',
      workspaceLabel: 'feat/oneoff',
      pipelineId: 'feature',
      goal: 'Another run',
      startedBy: 'user'
    })
    expect(dup).toMatchObject({ status: 'refused', code: 'one_off_run_active' })

    // Explicit stop archives one-off, preserves user workspace, and cannot be reopened.
    const stopped = await coordinator.stop('project:p1', started.run.runId)
    expect(stopped?.status).toBe('stopped')
    expect(stopped?.oneOff?.outcome).toBe('stopped')
    expect(stopped?.archivedAt).not.toBeNull()
    expect(ws.wasWorkspaceDeleted('worktree:wt-1')).toBe(false)
    expect(ws.reopenScope(started.run.scopeId)).toBe(false)
    db.close()
  })

  it('completes all-skipped one-off runs immediately without launching workers and archives on worktree removal', async () => {
    const { db, library, coordinator, engine, ws, runs } = setupOneOff()
    library.create('folder:f1', {
      id: 'skip-all',
      name: 'Skip All',
      starter: 'blank',
      actor: 'owner'
    })
    const def = library.get('folder:f1', 'skip-all')!
    library.saveDefinition('folder:f1', {
      definition: {
        ...def.definition!,
        stages: [
          {
            ...def.definition!.stages[0]!,
            skipConditions: [{ kind: 'workspace-kind', value: 'folder' }]
          }
        ]
      },
      expectedRevision: def.revision,
      actor: 'owner'
    })

    const skipped = await coordinator.start('folder:f1', {
      operationId: 'op-all-skip',
      workspaceId: 'folder:f1',
      workspaceLabel: 'Plain Folder',
      pipelineId: 'skip-all',
      goal: 'No-op on folder',
      startedBy: 'user',
      skipFacts: { diffLines: null, changedFiles: null, hasFolderMember: true }
    })
    expect(skipped.status).toBe('started')
    if (skipped.status === 'started') {
      expect(skipped.run.status).toBe('completed')
      expect(skipped.run.oneOff?.outcome).toBe('finished')
      expect(skipped.run.archivedAt).not.toBeNull()
    }

    // Worktree removal event archives an active one-off with outcome 'worktree-removed'.
    const active = await coordinator.start('project:p1', {
      operationId: 'op-rm',
      workspaceId: 'worktree:wt-rm',
      workspaceLabel: 'temp-branch',
      pipelineId: 'feature',
      goal: 'Watch worktree removal',
      startedBy: 'user'
    })
    expect(active.status).toBe('started')
    if (active.status === 'started') {
      ws.removeMember(active.run.scopeId, 'primary')
      const changes = await createFakeScopePort(ws).changes('project:p1', {
        scopeId: active.run.scopeId
      })
      await engine.handleScopeEvent('project:p1', changes.events.at(-1)!)
      const archived = runs.getRun('project:p1', active.run.runId)!
      expect(archived.status).toBe('stopped')
      expect(archived.oneOff?.outcome).toBe('worktree-removed')
    }
    db.close()
  })

  it('releases a removed worktree with the same outcome when the lost release is stopped again', async () => {
    const { db, coordinator, engine, scope, ws, runs } = setupOneOff()
    const started = await coordinator.start('project:p1', {
      operationId: 'op-rm-lost',
      workspaceId: 'worktree:wt-rm-lost',
      workspaceLabel: 'temp-branch',
      pipelineId: 'feature',
      goal: 'Watch worktree removal',
      startedBy: 'user'
    })
    if (started.status !== 'started') {
      throw new Error(started.reason)
    }
    const release = vi.spyOn(scope, 'release').mockRejectedValueOnce(new Error('reply lost'))
    ws.removeMember(started.run.scopeId, 'primary')
    const { events } = await scope.changes('project:p1', { scopeId: started.run.scopeId })
    await engine.handleScopeEvent('project:p1', events.at(-1)!)
    expect(runs.listPendingFinalizations('project:p1')).toHaveLength(1)

    await coordinator.stop('project:p1', started.run.runId)

    const [first, retried] = release.mock.calls.map(([, request]) => request)
    expect(first).toMatchObject({ outcome: 'worktree-removed' })
    expect(retried).toEqual(first)
    expect(runs.listPendingFinalizations('project:p1')).toEqual([])
    db.close()
  })

  it('runs the fix role after each failed review, and once more when the owner allows another round', async () => {
    const { db, library, coordinator, engine, scope, ws, runs } = setupOneOff({
      async readWorkspaceState() {
        return {
          state: 'git',
          headOid: 'b'.repeat(40),
          dirty: false,
          dirtyPaths: [],
          branch: 'feat/oneoff',
          activeSessions: 0
        }
      }
    })
    const feature = library.get('project:p1', 'feature')!
    const review = feature.definition!.stages.find((stage) => stage.id === 'review')!
    if (review.rounds?.mode !== 'check-then-fix') {
      throw new Error('Expected Review to check, then fix')
    }
    const check = { ...review.rounds.check, cast: null }
    library.saveDefinition('project:p1', {
      definition: {
        ...feature.definition!,
        stages: [{ ...review, rounds: { ...review.rounds, max: 2, check } }]
      },
      expectedRevision: feature.revision,
      actor: 'owner'
    })
    const startWorker = vi.spyOn(scope, 'startWorker')
    const started = await coordinator.start('project:p1', {
      operationId: 'op-review-rounds',
      workspaceId: 'worktree:wt-review',
      workspaceLabel: 'feat/oneoff',
      pipelineId: 'feature',
      goal: 'Fix search',
      startedBy: 'user'
    })
    if (started.status !== 'started') {
      throw new Error(started.reason)
    }
    const { runId, scopeId } = started.run
    const tick = () =>
      resumeWaitingStages(
        'project:p1',
        { runs, engine, scope, guard: new RunRecoveryGuard() },
        Number.POSITIVE_INFINITY
      )
    const advance = () => engine.advanceStage('project:p1', { runId, stageId: 'review' })
    const fail = (finding: ReportedFinding) =>
      engine.recordReviewerVerdict('project:p1', {
        runId,
        stageId: 'review',
        bySessionId: 'tool:reviewer',
        status: 'fail',
        summary: `Found ${findingName(finding)}`,
        findingKeys: [finding]
      })
    const roles = () => startWorker.mock.calls.map(([, request]) => request.role)

    await fail('search-drops-accents')
    await advance()
    await tick()
    expect(roles()).toEqual(['check', 'fix'])
    expect(startWorker.mock.lastCall?.[1].prompt).toContain('Found search-drops-accents')
    await advance()
    await tick()
    expect(roles()).toEqual(['check', 'fix', 'check'])

    const { decisionId } = await fail({
      id: 'search-misses-titles',
      title: 'Titles are never matched'
    })
    expect(decisionId).not.toBeNull()
    await tick()
    expect(roles()).toHaveLength(3)
    ws.settleDecision({
      scopeId,
      decisionId: decisionId!,
      optionId: 'more-rounds',
      text: null,
      settledBy: 'owner'
    })
    const { events } = await scope.changes('project:p1', { scopeId })
    expect(await engine.handleScopeEvent('project:p1', events.at(-1)!)).toBe(true)
    await tick()
    // the fixer must keep the stage until it hands over, though the last check still lacked a verdict.
    await tick()
    expect(roles()).toEqual(['check', 'fix', 'check', 'fix'])
    const { prompt } = startWorker.mock.lastCall![1]
    expect(prompt).toContain('Found search-misses-titles')
    // a finding's details can hold what an evaluator keeps from the agent it judges.
    expect(prompt).not.toContain('Titles are never matched')
    const run = runs.getRun('project:p1', runId)!
    const attempts = runs.replay.ledger
      .records('project:p1', runId)
      .filter((record) => record.record === 'attempt')
    expect(attempts.map(({ round }) => round)).toEqual(
      run.stages.review!.sessions.map(({ round }) => round)
    )
    db.close()
  })

  async function startBugFix(run: { exitCode: number | null; timedOut: boolean }) {
    const f = setupOneOff({
      async runSnapshot() {
        const head = 'b'.repeat(40)
        return {
          ...run,
          status: 'completed',
          stdout: 'cart total 12, expected 10',
          stderr: '',
          headBefore: head,
          headAfter: head,
          sourceChanged: false,
          durationMs: 15
        }
      }
    })
    const { library, coordinator, engine, scope, ws, runs } = f
    const bugFix = library.get('project:p1', 'bug-fix')!
    const [reproduce, ...later] = bugFix.definition!.stages
    library.saveDefinition('project:p1', {
      definition: {
        ...bugFix.definition!,
        stages: [{ ...reproduce!, handoffApproval: true }, ...later]
      },
      expectedRevision: bugFix.revision,
      actor: 'owner'
    })
    const startWorker = vi.spyOn(scope, 'startWorker')
    const started = await coordinator.start('project:p1', {
      operationId: 'op-bug-fix',
      workspaceId: 'worktree:wt-bug',
      workspaceLabel: 'wrong-total',
      pipelineId: 'bug-fix',
      goal: 'The cart total is wrong',
      startedBy: 'user'
    })
    if (started.status !== 'started') {
      throw new Error(started.reason)
    }
    const { runId, scopeId } = started.run
    const { memberKey } = startWorker.mock.lastCall![1]
    const stages = () => runs.getRun('project:p1', runId)!.stages
    return {
      db: f.db,
      startWorker,
      stages,
      handOver: async (testFilePath?: string) => {
        const { outcome } = await engine.advanceStage('project:p1', {
          runId,
          stageId: 'reproduce',
          ...(testFilePath
            ? {
                declaredTest: { memberKey, command: `sh ${testFilePath}`, testFilePath },
                lockedTestContents: 'exit 1\n'
              }
            : {})
        })
        return outcome
      },
      answer: async (optionId: string, text: string | null = null) => {
        const { decisionId } = stages().reproduce!.decisions.at(-1)!
        ws.settleDecision({ scopeId, decisionId, optionId, text, settledBy: 'owner' })
        const { events } = await scope.changes('project:p1', { scopeId })
        expect(await engine.handleScopeEvent('project:p1', events.at(-1)!)).toBe(true)
      },
      nextBrief: async () => {
        const before = startWorker.mock.calls.length
        await resumeWaitingStages(
          'project:p1',
          { runs, engine, scope, guard: new RunRecoveryGuard() },
          Number.POSITIVE_INFINITY
        )
        expect(startWorker).toHaveBeenCalledTimes(before + 1)
        return startWorker.mock.lastCall![1].prompt
      }
    }
  }

  it('makes the agent that revises a sent-back Reproduce declare its own test, and holds Fix to that one', async () => {
    const f = await startBugFix({ exitCode: 1, timedOut: false })
    expect(await f.handOver('total.sh')).toBe('needs-approval')
    expect(f.stages().fix!.lockedTest?.testFilePath).toBe('total.sh')

    await f.answer('send-back', 'Test the discount instead')
    expect(f.stages().fix!.lockedTest).toBeNull()
    const revision = await f.nextBrief()
    expect(revision).toContain('Test the discount instead')
    expect(revision).toContain('An earlier agent declared the test total.sh')
    expect(revision).toContain('"testCommand":')

    expect(await f.handOver()).toBe('failed')
    expect(f.stages().reproduce!.gateResults.at(-1)?.reason).toBe('missing_declared_test')
    expect(await f.handOver('discount.sh')).toBe('needs-approval')
    await f.answer('approve')
    const fix = await f.nextBrief()
    expect(fix).toContain('The reproduction test is discount.sh')
    expect(fix).not.toContain('"testCommand":')
    expect(f.stages().fix!.lockedTest?.testFilePath).toBe('discount.sh')
    f.db.close()
  })

  it('starts an agent when the owner retries a check that kept timing out', async () => {
    const f = await startBugFix({ exitCode: null, timedOut: true })
    for (let error = 0; error < 3; error++) {
      expect(await f.handOver('total.sh')).toBe('check-error')
    }
    await f.answer('retry')
    const brief = await f.nextBrief()
    expect(brief).toContain('Its last check could not finish:\ncart total 12, expected 10')
    expect(brief).toContain('An earlier agent declared the test total.sh')
    f.db.close()
  })
})
