import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PipelineLockedTests, sha256Hex } from './pipeline-locked-tests'
import { createEmptyStageState } from './pipeline-stage-helpers'
import {
  bugFixDefinition,
  createHarness,
  makeStage,
  MEMBER_API,
  ORCH_CALLER,
  UNVERIFIED_CALLER,
  USER_CALLER
} from './pipeline-test-harness'

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('WorkstreamPipelines', () => {
  it('SC-1 & SC-14: applies pipeline snapshot, opens first stage, and isolates library edits', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    await expect(
      h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, UNVERIFIED_CALLER)
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    const applied = await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)
    expect(applied.pipelineRun?.pipelineId).toBe('bug-fix')
    expect(applied.pipelineRun?.currentStageId).toBe('reproduce')
    expect(applied.pipelineRun?.stages.reproduce?.status).toBe('open')
    expect(applied.pipelineRun?.stages.fix?.status).toBe('waiting')

    // SC-14: Mutating library definition afterwards does not affect snapshotted run
    h.library['bug-fix']!.definition!.stages[3]!.rounds!.max = 2
    expect(h.getWorkstream().pipelineRun?.definition.stages[3]?.rounds?.max).toBe(3)

    // Liaison received pipeline-applied, orchestrator received pipeline-applied & stage-opened
    expect(h.signals.filter((s) => s.target === 'liaison').map((s) => s.signal.kind)).toEqual([
      'pipeline-applied'
    ])
    expect(h.signals.filter((s) => s.target === 'orchestrator').map((s) => s.signal.kind)).toEqual([
      'pipeline-applied',
      'stage-opened'
    ])

    // Invalid pipeline rejected with pipeline_invalid
    h.library.broken = {
      id: 'broken',
      filePath: '/tmp/broken.yaml',
      rawYaml: '',
      valid: false,
      definition: null,
      issues: [{ code: 'invalid', message: 'bad' }],
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    await expect(
      h.pipelines.apply('ws_1', { pipelineId: 'broken' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'pipeline_invalid' })
  })

  it('binds the interactive chat before its first turn and clears the binding if start fails', async () => {
    const h = createHarness({
      startInteractiveWorker: async (sessionId) => {
        const run = h.getWorkstream().pipelineRun
        expect(run?.currentStageId).toBe('brainstorm')
        expect(run?.stages.brainstorm?.sessions.map((session) => session.sessionId)).toEqual([
          sessionId
        ])
        throw new Error('Could not start brainstorm')
      }
    })
    cleanups.push(h.cleanup)

    await expect(h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)).rejects.toThrow(
      'Could not start brainstorm'
    )
    expect(h.getWorkstream().pipelineRun?.stages.brainstorm).toMatchObject({
      status: 'waiting',
      sessions: []
    })
    expect(h.getWorkstream().activity.some(({ kind }) => kind === 'stage-opened')).toBe(false)
  })

  it('SC-7, SC-8, SC-9: required skip floor, merged/separate handoffApproval, and interactive stage launch + advance', async () => {
    const h = createHarness({
      members: [],
      anchorRepoId: 'repo-anchor',
      anchorRepoPath: '/tmp/anchor-repo',
      liaisonEnabled: false
    })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)

    const wsAfterApply = h.getWorkstream()
    expect(wsAfterApply.pipelineRun?.currentStageId).toBe('brainstorm')
    expect(wsAfterApply.pipelineRun?.stages.brainstorm?.status).toBe('waiting-on-you')
    expect(h.launchedWorkers[0]?.interactive).toBe(true)
    expect(h.launchedWorkers[0]?.brief).toContain('quirky workstream stage inspect --id ws_1')

    // Advance without logic.md -> missing-outputs
    const missingRes = await h.pipelines.requestAdvance('ws_1', {}, USER_CALLER)
    expect(missingRes.outcome).toBe('missing-outputs')

    // Create logic.md and advance with user transport -> files stage-approval (gate: approval)
    h.existingFiles.add(join(h.homeDir, 'logic.md'))
    const approvalRes = await h.pipelines.requestAdvance('ws_1', {}, USER_CALLER)
    expect(approvalRes.outcome).toBe('needs-decision')
    if (approvalRes.outcome !== 'needs-decision') {
      throw new Error('expected decision')
    }

    await h.decisions.answer(
      { id: 'ws_1', decisionId: approvalRes.decision.id, optionId: 'approve' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('tech-spec')

    // SC-8: Tech spec has reviewer gate + handoffApproval: true
    h.existingFiles.add(join(h.homeDir, 'tech.md'))
    const specCheck = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', brief: 'check spec' },
      ORCH_CALLER
    )
    if (!specCheck.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'pass', summary: 'spec solid', findingKeys: [] },
      { agentSessionId: specCheck.binding.sessionId }
    )
    const handoffRes = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(handoffRes.outcome).toBe('needs-decision')
    if (handoffRes.outcome !== 'needs-decision') {
      throw new Error('expected handoff-approval')
    }
    expect(handoffRes.decision.stage?.kind).toBe('handoff-approval')

    await h.decisions.answer(
      { id: 'ws_1', decisionId: handoffRes.decision.id, optionId: 'approve' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('implement')

    // SC-7: Orchestrator skip request on required stage gets required-stage floor
    h.library.req = {
      id: 'req',
      filePath: '/tmp/req.yaml',
      rawYaml: '',
      valid: true,
      definition: {
        id: 'req',
        name: 'Req',
        description: '',
        defaultFor: [],
        stages: [makeStage({ id: 's1', name: 'S1', required: true })]
      },
      issues: [],
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    await h.pipelines.switchPipeline('ws_1', { pipelineId: 'req', startStageId: 's1' }, USER_CALLER)
    const skipReq = await h.pipelines.requestSkip('ws_1', { reason: 'docs only' }, ORCH_CALLER)
    expect(skipReq.decision?.floor).toBe('required-stage')
  })

  it('restart reconciliation cleans git artifacts before mutate, resets checking-gate, stops stale sessions, and refiles without duplicates', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    const def = bugFixDefinition()
    const reproState = createEmptyStageState('reproduce')
    reproState.status = 'passed'
    reproState.passedBy = 'gate'
    reproState.sessions.push({
      sessionId: 'stale_repro_sess',
      role: 'work',
      memberKey: MEMBER_API,
      hostId: 'local',
      surface: 'chat',
      agent: 'claude',
      model: null,
      family: 'claude',
      castReason: 'default',
      round: null,
      relaunchOf: null,
      taintedAsAuthor: false,
      startedAt: '2026-12-07T09:51:00.000Z',
      endedAt: null
    })

    const fixState = createEmptyStageState('fix')
    fixState.status = 'checking-gate'
    fixState.consecutiveCheckErrors = 2 // +1 from restart = 3 -> should file check-errors!
    fixState.attempts = 3 // >= 3 -> should file attempts-exhausted!
    fixState.gateRun = {
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [{ memberKey: MEMBER_API, path: '/tmp/fake-wt' }],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    }

    await h.mutateWorkstream((draft) => {
      draft.pipelineRun = {
        id: 'prun_restart',
        pipelineId: 'bug-fix',
        definition: def,
        status: 'running',
        currentStageId: 'fix',
        stages: {
          reproduce: reproState,
          fix: fixState,
          simplify: createEmptyStageState('simplify'),
          review: createEmptyStageState('review'),
          'draft-pr': createEmptyStageState('draft-pr')
        },
        orchestratorUnresponsiveSince: null,
        rewakeSentAt: null,
        appliedAt: '2026-12-07T09:50:00.000Z',
        updatedAt: '2026-12-07T09:55:00.000Z'
      }
    })

    await h.pipelines.start()

    expect(h.restoredOverlays).toEqual([{ dir: h.apiDir, path: 'test/repro.test.ts' }])
    expect(h.removedTempWorktrees).toEqual([{ dir: h.apiDir, path: '/tmp/fake-wt' }])
    expect(h.prunedDirs).toEqual([h.apiDir])
    expect(h.stoppedSessions).toContain('stale_repro_sess')

    const after = h.getWorkstream()
    expect(after.pipelineRun?.stages.fix?.status).toBe('open')
    expect(after.pipelineRun?.stages.fix?.gateRun).toBeNull()
    expect(after.pipelineRun?.stages.fix?.gateResults[0]?.reason).toBe('interrupted-by-restart')
    expect(after.pipelineRun?.stages.fix?.consecutiveCheckErrors).toBe(3)
    expect(after.decisions?.some((d) => d.stage?.kind === 'attempts-exhausted')).toBe(true)
    expect(after.decisions?.some((d) => d.stage?.kind === 'check-errors')).toBe(true)

    // Re-running start() is idempotent and does not duplicate unsettled decisions
    const countBefore = after.decisions?.length ?? 0
    await h.pipelines.start()
    expect(h.getWorkstream().decisions?.length).toBe(countBefore)
  })

  it('refuses reopening withdrawn or old-run stage decisions, while allowing reopening precedent-retired decisions', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    await h.pipelines.apply(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'reproduce' },
      USER_CALLER
    )
    const skip1 = await h.pipelines.requestSkip('ws_1', { reason: 'skip me' }, ORCH_CALLER)
    const dec1 = skip1.decision!

    // Answer as user, then mark retired (as precedent retirement does)
    await h.decisions.answer(
      { id: 'ws_1', decisionId: dec1.id, optionId: 'keep' },
      { agentSessionId: null }
    )
    await h.mutateWorkstream((draft) => {
      draft.decisions!.find((d) => d.id === dec1.id)!.retired = true
    })

    // Precedent-retired decision CAN be reopened
    await expect(
      h.decisions.reopen(
        { id: 'ws_1', decisionId: dec1.id, optionId: 'skip' },
        { agentSessionId: null }
      )
    ).resolves.toMatchObject({ decision: { id: dec1.id } })

    // Now switch pipeline -> old run decisions from new perspective have old pipelineRunId
    const skip2 = await h.pipelines.requestSkip('ws_1', { reason: 'still open' }, ORCH_CALLER)
    const dec2 = skip2.decision!
    await h.pipelines.switchPipeline(
      'ws_1',
      { pipelineId: 'feature', startStageId: 'brainstorm' },
      USER_CALLER
    )

    // dec2 was withdrawn AND belongs to old pipelineRunId -> reopen refused!
    await expect(
      h.decisions.reopen(
        { id: 'ws_1', decisionId: dec2.id, optionId: 'skip' },
        { agentSessionId: null }
      )
    ).rejects.toMatchObject({ reason: 'decision_state' })
  })

  it('C1: approving or accepting a stage ends its live bindings and stops those sessions post-commit', async () => {
    const h = createHarness({ members: [], liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)
    const brainstormSessionId = h.launchedWorkers[0]!.sessionId
    expect(h.aliveSessions.has(brainstormSessionId)).toBe(true)

    h.existingFiles.add(join(h.homeDir, 'logic.md'))
    const approvalRes = await h.pipelines.requestAdvance('ws_1', {}, USER_CALLER)
    if (approvalRes.outcome !== 'needs-decision') {
      throw new Error('expected approval decision')
    }
    await h.decisions.answer(
      { id: 'ws_1', decisionId: approvalRes.decision.id, optionId: 'approve' },
      { agentSessionId: null }
    )

    expect(h.stoppedSessions).toContain(brainstormSessionId)
    expect(h.aliveSessions.has(brainstormSessionId)).toBe(false)
    expect(h.getWorkstream().pipelineRun?.stages.brainstorm?.sessions[0]?.endedAt).not.toBeNull()

    // Also test round-cap accept on tech-spec with a live check session
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.definition.stages[1]!.rounds!.max = 1
    })
    const specCheck = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', brief: 'check spec' },
      ORCH_CALLER
    )
    if (!specCheck.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'at cap', findingKeys: ['f1'] },
      { agentSessionId: specCheck.binding.sessionId }
    )
    const capDec = h
      .getWorkstream()
      .decisions?.find((d) => d.stage?.stageId === 'tech-spec' && d.stage.kind === 'round-cap')
    if (!capDec) {
      throw new Error('expected round-cap decision')
    }
    await h.decisions.answer(
      { id: 'ws_1', decisionId: capDec.id, optionId: 'accept' },
      { agentSessionId: null }
    )
    expect(h.stoppedSessions).toContain(specCheck.binding.sessionId)
    expect(h.getWorkstream().pipelineRun?.stages['tech-spec']?.sessions[0]?.endedAt).not.toBeNull()
  })

  it('C2: switchPipeline copies carried-over lockedTest file to the new pipelineRunId so Fix can read it', async () => {
    const h = createHarness({ useRealLockedTests: true, liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)
    const oldRunId = h.getWorkstream().pipelineRun!.id
    const lockedContent = 'test("repro", () => { throw new Error("bug") })\n'
    const store = new PipelineLockedTests(h.tempRoot)
    const { sha256 } = await store.save({
      workstreamId: 'ws_1',
      pipelineRunId: oldRunId,
      stageId: 'reproduce',
      utf8: lockedContent
    })
    expect(sha256).toBe(sha256Hex(lockedContent))

    await h.pipelines.writeHandoff(
      'ws_1',
      { note: 'reproduced', testCommand: 'vitest run repro', testFile: 'repro.test.ts' },
      ORCH_CALLER
    )
    const reproAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(reproAdv.outcome).toBe('passed')

    const switched = await h.pipelines.switchPipeline(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'fix' },
      USER_CALLER
    )
    const newRunId = switched.pipelineRun!.id
    expect(newRunId).not.toBe(oldRunId)
    expect(switched.pipelineRun?.stages.reproduce?.status).toBe('passed')
    expect(switched.pipelineRun?.stages.fix?.lockedTest?.contentsSha256).toBe(sha256)

    const verified = await store.readVerified({
      workstreamId: 'ws_1',
      pipelineRunId: newRunId,
      stageId: 'reproduce',
      expectedSha256: sha256
    })
    expect(verified).toEqual({ ok: true, utf8: lockedContent })
  })

  it('C2: switchPipeline rethrows and leaves state untouched if copying carried-over lockedTest fails', async () => {
    const h = createHarness({ useRealLockedTests: true, liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)
    const oldRunId = h.getWorkstream().pipelineRun!.id
    const store = new PipelineLockedTests(h.tempRoot)
    await store.save({
      workstreamId: 'ws_1',
      pipelineRunId: oldRunId,
      stageId: 'reproduce',
      utf8: 'test("repro", () => { throw new Error("bug") })\n'
    })
    await h.pipelines.writeHandoff(
      'ws_1',
      { note: 'reproduced', testCommand: 'vitest run repro', testFile: 'repro.test.ts' },
      ORCH_CALLER
    )
    const reproAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(reproAdv.outcome).toBe('passed')

    // Delete the source locked test file so copyFile fails during switchPipeline
    rmSync(store.pathFor('ws_1', oldRunId, 'reproduce'))

    await expect(
      h.pipelines.switchPipeline(
        'ws_1',
        { pipelineId: 'bug-fix', startStageId: 'fix' },
        USER_CALLER
      )
    ).rejects.toThrow()

    const after = h.getWorkstream()
    expect(after.pipelineRun?.id).toBe(oldRunId)
    expect(after.pipelineRun?.currentStageId).toBe('fix')
    expect(after.activity.some((a) => a.kind === 'pipeline-switched')).toBe(false)
  })

  it('C5: stops leaked worker if switchPipeline commits while launchWorker is awaiting', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)

    h.setOnLaunchWorker(async () => {
      h.setOnLaunchWorker(null)
      await h.pipelines.switchPipeline(
        'ws_1',
        { pipelineId: 'bug-fix', startStageId: 'draft-pr' },
        USER_CALLER
      )
    })

    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'r1' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'pipeline_not_active' })

    const leakedWorker = h.launchedWorkers[0]!.sessionId
    expect(h.stoppedSessions).toContain(leakedWorker)
    expect(h.aliveSessions.has(leakedWorker)).toBe(false)
  })

  it('S2: refuses apply() when a pipeline already exists and leaves the active run untouched', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    const first = await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)
    const firstRunId = first.pipelineRun!.id

    await expect(
      h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'pipeline_already_exists' })

    const after = h.getWorkstream()
    expect(after.pipelineRun?.id).toBe(firstRunId)
    expect(after.pipelineRun?.pipelineId).toBe('bug-fix')
  })

  it('X5: preserves gateRun.overlay when overlay restore fails on startup and clears it after retry succeeds', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    const def = bugFixDefinition()
    const fixState = createEmptyStageState('fix')
    fixState.status = 'checking-gate'
    fixState.gateRun = {
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [{ memberKey: MEMBER_API, path: '/tmp/fake-wt' }],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    }

    await h.mutateWorkstream((draft) => {
      draft.pipelineRun = {
        id: 'prun_overlay_fail',
        pipelineId: 'bug-fix',
        definition: def,
        status: 'running',
        currentStageId: 'fix',
        stages: {
          reproduce: { ...createEmptyStageState('reproduce'), status: 'passed', passedBy: 'gate' },
          fix: fixState,
          simplify: createEmptyStageState('simplify'),
          review: createEmptyStageState('review'),
          'draft-pr': createEmptyStageState('draft-pr')
        },
        orchestratorUnresponsiveSince: null,
        rewakeSentAt: null,
        appliedAt: '2026-12-07T09:50:00.000Z',
        updatedAt: '2026-12-07T09:55:00.000Z'
      }
    })

    h.setFailOverlayRestore(true)
    await h.pipelines.start()

    const afterFirstStart = h.getWorkstream()
    expect(afterFirstStart.pipelineRun?.stages.fix?.status).toBe('open')
    expect(afterFirstStart.pipelineRun?.stages.fix?.gateResults[0]?.reason).toBe(
      'interrupted-by-restart'
    )
    expect(afterFirstStart.pipelineRun?.stages.fix?.consecutiveCheckErrors).toBe(1)
    expect(afterFirstStart.pipelineRun?.stages.fix?.gateRun).toEqual({
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    })
    expect(h.restoredOverlays).toEqual([])

    // Retry succeeds on next start(): overlay is restored and gateRun is cleared without double-counting errors
    h.setFailOverlayRestore(false)
    await h.pipelines.start()

    expect(h.restoredOverlays).toEqual([{ dir: h.apiDir, path: 'test/repro.test.ts' }])
    const afterSecondStart = h.getWorkstream()
    expect(afterSecondStart.pipelineRun?.stages.fix?.gateRun).toBeNull()
    expect(afterSecondStart.pipelineRun?.stages.fix?.consecutiveCheckErrors).toBe(1)
  })

  it('X5-reconcile: preserves gateRun.overlay when resolveLocalWorkspace returns null on startup and clears after retry', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    const def = bugFixDefinition()
    const fixState = createEmptyStageState('fix')
    fixState.status = 'checking-gate'
    fixState.gateRun = {
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    }

    await h.mutateWorkstream((draft) => {
      draft.pipelineRun = {
        id: 'prun_overlay_unresolvable',
        pipelineId: 'bug-fix',
        definition: def,
        status: 'running',
        currentStageId: 'fix',
        stages: {
          reproduce: { ...createEmptyStageState('reproduce'), status: 'passed', passedBy: 'gate' },
          fix: fixState,
          simplify: createEmptyStageState('simplify'),
          review: createEmptyStageState('review'),
          'draft-pr': createEmptyStageState('draft-pr')
        },
        orchestratorUnresponsiveSince: null,
        rewakeSentAt: null,
        appliedAt: '2026-12-07T09:50:00.000Z',
        updatedAt: '2026-12-07T09:55:00.000Z'
      }
    })

    h.unresolvableWorkspaces.add(MEMBER_API)
    await h.pipelines.start()

    const afterUnresolved = h.getWorkstream()
    expect(afterUnresolved.pipelineRun?.stages.fix?.gateRun).toEqual({
      startedAt: '2026-12-07T09:55:00.000Z',
      priorStatus: 'open',
      tempWorktrees: [],
      overlay: { memberKey: MEMBER_API, path: 'test/repro.test.ts' }
    })
    expect(h.restoredOverlays).toEqual([])

    h.unresolvableWorkspaces.delete(MEMBER_API)
    await h.pipelines.start()

    expect(h.restoredOverlays).toEqual([{ dir: h.apiDir, path: 'test/repro.test.ts' }])
    expect(h.getWorkstream().pipelineRun?.stages.fix?.gateRun).toBeNull()
  })
})
