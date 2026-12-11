import { afterEach, describe, expect, it } from 'vitest'
import {
  createHarness,
  makeStage,
  MEMBER_API,
  ORCH_CALLER,
  USER_CALLER
} from './pipeline-test-harness'

const cleanups: (() => void)[] = []

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()!()
  }
})

describe('WorkstreamPipelines rounds, verdicts, taint, relaunch, and cast', () => {
  it('SC-3 & SC-6: Review rounds pass cleanly on check-2 with continueSession on fix, and small diff skips Simplify', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)
    h.diffNumstats.set(h.apiDir, 12) // < 20 lines for Simplify skip condition

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix' }, USER_CALLER)

    // 1. Reproduce: declare test and advance
    await h.pipelines.writeHandoff(
      'ws_1',
      { note: 'Reproduced drop', testCommand: 'vitest run paste', testFile: 'paste.test.ts' },
      ORCH_CALLER
    )
    const reproRes = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(reproRes.outcome).toBe('passed')
    expect(h.getWorkstream().pipelineRun?.stages.reproduce?.lockedTest?.contentsSha256).toBe(
      'sha256_locked_test'
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('fix')
    expect(h.getWorkstream().pipelineRun?.stages.fix?.lockedTest?.contentsSha256).toBe(
      'sha256_locked_test'
    )

    // 2. Fix: launch Claude worker (records author), write handoff, advance -> Simplify skips -> Review opens!
    const fixLaunch = await h.pipelines.launchSession(
      'ws_1',
      { role: 'work', memberWorkspaceKey: MEMBER_API, brief: 'Fix it' },
      ORCH_CALLER
    )
    expect(fixLaunch.ok).toBe(true)
    if (!fixLaunch.ok) {
      throw new Error('expected ok')
    }

    await h.mutateWorkstream((draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: fixLaunch.binding.sessionId,
            agent: 'claude',
            model: 'claude-sonnet-4-5',
            family: 'claude',
            attributed: true,
            recordedAt: '2026-12-07T10:02:00.000Z'
          }
        ]
      }
    })
    await h.pipelines.writeHandoff('ws_1', { note: 'Fixed paste guard' }, ORCH_CALLER)
    const fixRes = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(fixRes.outcome).toBe('passed')

    // SC-6: Simplify skipped by condition; Review opened with Fix's handoff note
    const afterFix = h.getWorkstream()
    expect(afterFix.pipelineRun?.stages.simplify?.status).toBe('skipped')
    expect(afterFix.pipelineRun?.stages.simplify?.skippedBy).toBe('condition')
    expect(afterFix.pipelineRun?.currentStageId).toBe('review')
    const { stage: view } = await h.pipelines.showStage('ws_1', {}, ORCH_CALLER)
    expect(view.previousHandoff).toBe('Fixed paste guard')

    // 3. Review Round 1: check resolves to codex (different-family)
    const check1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'Review round 1' },
      ORCH_CALLER
    )
    expect(check1.ok).toBe(true)
    if (!check1.ok) {
      throw new Error('expected ok')
    }
    expect(check1.binding.agent).toBe('codex')
    expect(check1.binding.round).toBe(1)

    // Cannot launch fix before fail verdict
    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'fix', memberWorkspaceKey: MEMBER_API, brief: 'Fix before check' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'round_check_required' })

    // Check 1 records fail
    await h.pipelines.recordVerdict(
      'ws_1',
      {
        verdict: 'fail',
        summary: '3 findings',
        findingKeys: ['missing-edge', 'null-check', 'test-gap']
      },
      { agentSessionId: check1.binding.sessionId }
    )

    // Fix launches -> continues fix-1 session via sendTurn!
    const reviewFix = await h.pipelines.launchSession(
      'ws_1',
      { role: 'fix', memberWorkspaceKey: MEMBER_API, brief: 'Address 3 findings' },
      ORCH_CALLER
    )
    expect(reviewFix.ok).toBe(true)
    if (!reviewFix.ok) {
      throw new Error('expected ok')
    }
    expect(reviewFix.binding.sessionId).toBe(fixLaunch.binding.sessionId)
    expect(h.sentTurns.some((t) => t.sessionId === fixLaunch.binding.sessionId)).toBe(true)
    h.treeFingerprints.set(h.apiDir, 'fp_api_2')

    // 4. Review Round 2: check launches round 2 -> records clean PASS -> advances without waking fix
    const check2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'Review round 2' },
      ORCH_CALLER
    )
    expect(check2.ok).toBe(true)
    if (!check2.ok) {
      throw new Error('expected ok')
    }
    expect(check2.binding.round).toBe(2)

    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'pass', summary: '2 fixed, 1 rejected by design', findingKeys: [] },
      { agentSessionId: check2.binding.sessionId }
    )
    await h.pipelines.writeHandoff(
      'ws_1',
      { note: '2 fixed, 1 rejected: paste guard is per tab by design' },
      ORCH_CALLER
    )
    const reviewAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(reviewAdv.outcome).toBe('passed')
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('draft-pr')
  })

  it('SC-4 & SC-5: enforces author refusal, required-stage floor on cap, no-op reopen, and rollback on different answer', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    // Optional stage variant for liaison settlement test + required stage test
    h.library['cap-test'] = {
      id: 'cap-test',
      filePath: '/tmp/cap-test.yaml',
      rawYaml: '',
      valid: true,
      definition: {
        id: 'cap-test',
        name: 'Cap test',
        description: '',
        defaultFor: [],
        stages: [
          makeStage({
            id: 'docs-review',
            name: 'Docs review',
            required: false,
            gate: { kind: 'reviewer' },
            rounds: {
              mode: 'check-then-fix',
              max: 2,
              stopOnNoProgress: true,
              check: { cast: null, skill: null, prompt: 'Check docs' },
              fix: { cast: null, skill: null, prompt: 'Fix docs' }
            }
          }),
          makeStage({
            id: 'code-review',
            name: 'Code review',
            required: true,
            gate: { kind: 'reviewer' },
            rounds: {
              mode: 'check-then-fix',
              max: 2,
              stopOnNoProgress: true,
              check: { cast: null, skill: null, prompt: 'Check code' },
              fix: { cast: null, skill: null, prompt: 'Fix code' }
            }
          }),
          makeStage({
            id: 'draft-pr',
            name: 'Draft PR',
            gate: { kind: 'orchestrator' }
          })
        ]
      },
      issues: [],
      updatedAt: '2026-12-07T10:00:00.000Z'
    }

    await h.pipelines.apply('ws_1', { pipelineId: 'cap-test' }, USER_CALLER)

    // Add a standing rule for liaison
    await h.decisions.addRule(
      { id: 'ws_1', text: 'Accept if only low findings remain' },
      { agentSessionId: null }
    )

    // Round 1 fail + fix
    const c1 = await h.pipelines.launchSession('ws_1', { role: 'check', brief: 'r1' }, ORCH_CALLER)
    if (!c1.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'issue 1', findingKeys: ['k1'] },
      { agentSessionId: c1.binding.sessionId }
    )
    const f1 = await h.pipelines.launchSession('ws_1', { role: 'fix', brief: 'f1' }, ORCH_CALLER)
    if (!f1.ok) {
      throw new Error('expected ok')
    }

    // SC-5: Author f1 tries to record verdict -> refused with verdict_from_author + activity
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'LGTM', findingKeys: [] },
        { agentSessionId: f1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    // Also test an author who IS bound as check (tainted / authored earlier) -> verdict_from_author
    await h.mutateWorkstream((draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: c1.binding.sessionId,
            agent: 'claude',
            model: null,
            family: 'claude',
            attributed: true,
            recordedAt: '2026-12-07T10:01:00.000Z'
          }
        ]
      }
    })
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'self-approve', findingKeys: [] },
        { agentSessionId: c1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'verdict_from_author' })
    expect(h.getWorkstream().activity.some((a) => a.kind === 'stage-verdict-refused')).toBe(true)

    // Clear taint and bump tree fingerprint so c2 can proceed to cap round 2
    await h.mutateWorkstream((draft) => {
      draft.authorship = {}
    })
    h.treeFingerprints.set(h.apiDir, 'fp_api_2')

    const c2 = await h.pipelines.launchSession('ws_1', { role: 'check', brief: 'r2' }, ORCH_CALLER)
    if (!c2.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'low finding', findingKeys: ['k2'] },
      { agentSessionId: c2.binding.sessionId }
    )

    // Cap-round decision filed right away BEFORE fix
    const capDec = h.getWorkstream().decisions?.find((d) => d.stage?.kind === 'round-cap')
    expect(capDec).toBeDefined()
    expect(capDec?.floor).toBeNull()
    expect(capDec?.state).toBe('awaiting-liaison')

    // Fix refused while round-cap decision is open
    await expect(
      h.pipelines.launchSession('ws_1', { role: 'fix', brief: 'f2' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'round_check_required' })

    // Liaison settles optional docs-review cap as accept -> code-review opens
    const rule = h.getWorkstream().rules![0]!
    await h.decisions.settle(
      { id: 'ws_1', decisionId: capDec!.id, optionId: 'accept', precedentId: rule.id },
      { agentSessionId: 'liaison_1' }
    )
    expect(h.getWorkstream().pipelineRun?.stages['docs-review']?.status).toBe('passed')
    expect(h.getWorkstream().pipelineRun?.stages['docs-review']?.passedBy).toBe('accepted')
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('code-review')

    // Now on required code-review, hit round 2 cap
    const cr1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', brief: 'cr1' },
      ORCH_CALLER
    )
    if (!cr1.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'bug', findingKeys: ['c1'] },
      { agentSessionId: cr1.binding.sessionId }
    )
    h.treeFingerprints.set(h.apiDir, 'fp_api_3')
    const cr2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', brief: 'cr2' },
      ORCH_CALLER
    )
    if (!cr2.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'minor', findingKeys: ['c2'] },
      { agentSessionId: cr2.binding.sessionId }
    )

    const reqCapDec = h
      .getWorkstream()
      .decisions?.find((d) => d.stage?.stageId === 'code-review' && d.stage.kind === 'round-cap')
    expect(reqCapDec?.floor).toBe('required-stage')
    expect(reqCapDec?.state).toBe('waiting-on-you')

    // User accepts -> Draft PR opens and launches a worker
    await h.decisions.answer(
      { id: 'ws_1', decisionId: reqCapDec!.id, optionId: 'accept' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('draft-pr')
    const prWorker = await h.pipelines.launchSession(
      'ws_1',
      { role: 'work', brief: 'open draft pr' },
      ORCH_CALLER
    )
    if (!prWorker.ok) {
      throw new Error('expected ok')
    }

    // Reopen with SAME answer -> no-op, Draft PR stays open & worker alive
    await h.decisions.reopen(
      { id: 'ws_1', decisionId: reqCapDec!.id, optionId: 'accept' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('draft-pr')
    expect(h.aliveSessions.has(prWorker.binding.sessionId)).toBe(true)

    // Reopen with DIFFERENT answer (more-rounds) -> stops Draft PR worker, resets Draft PR to waiting, reopens code-review with +1 round
    await h.decisions.reopen(
      { id: 'ws_1', decisionId: reqCapDec!.id, optionId: 'more-rounds' },
      { agentSessionId: null }
    )
    const afterReopen = h.getWorkstream()
    expect(afterReopen.pipelineRun?.currentStageId).toBe('code-review')
    expect(afterReopen.pipelineRun?.stages['code-review']?.status).toBe('in-round')
    expect(afterReopen.pipelineRun?.stages['code-review']?.extraRounds).toBe(1)
    expect(afterReopen.pipelineRun?.stages['draft-pr']?.status).toBe('waiting')
    expect(h.aliveSessions.has(prWorker.binding.sessionId)).toBe(false)
    expect(h.stoppedSessions).toContain(prWorker.binding.sessionId)
  })

  it('SC-12 & SC-13: cast-fallback & missing-skill decisions, and switchPipeline withdraws old decisions & carries over passed stages', async () => {
    const h = createHarness({
      enabledAgents: [
        { agent: 'claude', defaultModel: 'claude-sonnet-4-5', isStructuredNativeChat: true }
      ],
      missingSkills: new Set(['brainstorming'])
    })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'feature' }, USER_CALLER)

    // SC-12: Brainstorm had missing skill -> decision filed, stage-session-launch-failed emitted
    const missingSkillDec = h
      .getWorkstream()
      .decisions?.find((d) => d.stage?.kind === 'missing-skill')
    expect(missingSkillDec).toBeDefined()

    // Switch to bug-fix at review, while Brainstorm is NOT passed and a mock stage IS passed
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.definition.stages[0]!.name = 'Reproduce'
      draft.pipelineRun!.stages.brainstorm!.status = 'passed'
      draft.pipelineRun!.stages.brainstorm!.handoffNote = 'Repro handoff kept'
      draft.pipelineRun!.stages.brainstorm!.outputs = { repro: 'paste.test.ts' }
      draft.pipelineRun!.stages.brainstorm!.sessions.push({
        sessionId: 'old_sess_1',
        role: 'work',
        memberKey: null,
        hostId: 'local',
        surface: 'chat',
        agent: 'claude',
        model: null,
        family: 'claude',
        castReason: 'test',
        round: null,
        relaunchOf: null,
        taintedAsAuthor: false,
        startedAt: '2026-12-07T10:00:00.000Z',
        endedAt: null
      })
    })

    const switched = await h.pipelines.switchPipeline(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'review' },
      USER_CALLER
    )

    // Old decision withdrawn with settlement.withdrawn = true, old session stopped
    const withdrawnOld = switched.decisions?.find((d) => d.id === missingSkillDec!.id)
    expect(withdrawnOld?.state).toBe('settled')
    expect(withdrawnOld?.settlement?.withdrawn).toBe(true)
    expect(withdrawnOld?.retired).toBe(true)
    expect(h.stoppedSessions).toContain('old_sess_1')

    // Pre-startStageId stages: Reproduce carried over passed state, Fix & Simplify skipped by user
    expect(switched.pipelineRun?.stages.reproduce?.status).toBe('passed')
    expect(switched.pipelineRun?.stages.reproduce?.handoffNote).toBe('Repro handoff kept')
    expect(switched.pipelineRun?.stages.fix?.status).toBe('skipped')
    expect(switched.pipelineRun?.stages.fix?.skippedBy).toBe('user')
    expect(switched.pipelineRun?.stages.simplify?.status).toBe('skipped')
    expect(switched.pipelineRun?.currentStageId).toBe('review')

    // SC-12: Review check requires different-family, author is Claude, only Claude enabled -> no-agent-fits
    await h.mutateWorkstream((draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: 'author_claude_1',
            agent: 'claude',
            model: 'claude-sonnet-4-5',
            family: 'claude',
            attributed: true,
            recordedAt: '2026-12-07T10:01:00.000Z'
          }
        ]
      }
    })
    const castFail = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'review' },
      ORCH_CALLER
    )
    expect(castFail.ok).toBe(false)
    if (castFail.ok) {
      throw new Error('expected no-agent-fits')
    }
    expect(castFail.reason).toBe('no-agent-fits')
    expect(castFail.decision.options.map((o) => o.id)).toEqual(['allow:claude', 'relax', 'stop'])

    // Answer allow:claude -> overrides cast for next launch and is consumed
    await h.decisions.answer(
      { id: 'ws_1', decisionId: castFail.decision.id, optionId: 'allow:claude' },
      { agentSessionId: null }
    )
    const launchedAfterOverride = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'review with override' },
      ORCH_CALLER
    )
    expect(launchedAfterOverride.ok).toBe(true)
    expect(h.getWorkstream().pipelineRun?.stages.review?.castOverrides.check).toBeUndefined()
  })

  it('reopens after stopped or completed, enforces relaunch budget, and detects unchanged tree no-progress', async () => {
    const h = createHarness()
    cleanups.push(h.cleanup)

    await h.pipelines.apply(
      'ws_1',
      { pipelineId: 'bug-fix', startStageId: 'simplify' },
      USER_CALLER
    )

    // Single-agent Simplify round 1
    const s1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'work', memberWorkspaceKey: MEMBER_API, brief: 'simplify r1' },
      ORCH_CALLER
    )
    expect(s1.ok).toBe(true)
    if (!s1.ok) {
      throw new Error('expected ok')
    }
    expect(s1.binding.round).toBe(1)

    // Unchanged tree fingerprint at round 2 launch -> ends rounds early and advances (orchestrator gate)
    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'work', memberWorkspaceKey: MEMBER_API, brief: 'simplify r2' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'round_cap_reached' })
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('review')

    // Relaunch budget: Review has relaunches: 2
    const c1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'check 1' },
      ORCH_CALLER
    )
    if (!c1.ok) {
      throw new Error('expected ok')
    }
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[0]!.endedAt = '2026-12-07T10:03:00.000Z'
    })
    const rel1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'relaunch 1' },
      ORCH_CALLER
    )
    expect(rel1.ok).toBe(true)
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[1]!.endedAt = '2026-12-07T10:04:00.000Z'
    })
    const rel2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'relaunch 2' },
      ORCH_CALLER
    )
    expect(rel2.ok).toBe(true)
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[2]!.endedAt = '2026-12-07T10:05:00.000Z'
    })
    await expect(
      h.pipelines.launchSession(
        'ws_1',
        { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'relaunch 3' },
        ORCH_CALLER
      )
    ).rejects.toMatchObject({ reason: 'relaunches_exhausted' })

    const relDec = h
      .getWorkstream()
      .decisions?.find((d) => d.stage?.kind === 'relaunches-exhausted')
    expect(relDec).toBeDefined()

    // Stop pipeline via decision -> then reopen to allow-more -> resumes pipelineRun to 'running'!
    await h.decisions.answer(
      { id: 'ws_1', decisionId: relDec!.id, optionId: 'stop' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.status).toBe('stopped')

    await h.decisions.reopen(
      { id: 'ws_1', decisionId: relDec!.id, optionId: 'allow-more' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.status).toBe('running')
    expect(h.getWorkstream().pipelineRun?.stages.review?.extraRelaunches).toBe(2)

    // Skip via user -> advances to draft-pr -> pass -> completes -> reopen skip to keep resumes from completed!
    const skipReq = await h.pipelines.requestSkip('ws_1', { reason: 'skip review' }, ORCH_CALLER)
    await h.decisions.answer(
      { id: 'ws_1', decisionId: skipReq.decision!.id, optionId: 'skip' },
      { agentSessionId: null }
    )
    await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(h.getWorkstream().pipelineRun?.status).toBe('completed')

    await h.decisions.reopen(
      { id: 'ws_1', decisionId: skipReq.decision!.id, optionId: 'keep' },
      { agentSessionId: null }
    )
    expect(h.getWorkstream().pipelineRun?.status).toBe('running')
    expect(h.getWorkstream().pipelineRun?.currentStageId).toBe('review')
    expect(h.getWorkstream().pipelineRun?.stages['draft-pr']?.status).toBe('waiting')
  })

  it('C4: rejects verdicts from ended or earlier-round check sessions and ignores round-1 PASS in round 2', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)

    const check1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'r1' },
      ORCH_CALLER
    )
    if (!check1.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'bug', findingKeys: ['k1'] },
      { agentSessionId: check1.binding.sessionId }
    )

    // Ended check session in the same round cannot submit a verdict
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[0]!.endedAt = '2026-12-07T10:02:00.000Z'
    })
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'after end', findingKeys: [] },
        { agentSessionId: check1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    // Re-open check1 binding for round-1 stale check test, then advance to round 2
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.sessions[0]!.endedAt = null
    })
    h.treeFingerprints.set(h.apiDir, 'fp_api_2')
    const check2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'r2' },
      ORCH_CALLER
    )
    if (!check2.ok) {
      throw new Error('expected ok')
    }

    // Round-1 check session cannot submit a verdict during round 2
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'stale r1', findingKeys: [] },
        { agentSessionId: check1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    expect(h.getWorkstream().activity.some((a) => a.kind === 'stage-verdict-refused')).toBe(true)

    // Round-1 PASS + round-2 FAIL -> evaluateReviewerGate must fail in round 2
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.verdicts = [
        {
          bySessionId: check1.binding.sessionId,
          relayedBy: null,
          memberKey: MEMBER_API,
          round: 1,
          status: 'pass',
          summary: 'r1 pass',
          findingKeys: [],
          headByMember: { [MEMBER_API]: 'head_api_1' },
          at: '2026-12-07T10:01:00.000Z'
        },
        {
          bySessionId: check2.binding.sessionId,
          relayedBy: null,
          memberKey: MEMBER_API,
          round: 2,
          status: 'fail',
          summary: 'r2 fail',
          findingKeys: ['f2'],
          headByMember: { [MEMBER_API]: 'head_api_1' },
          at: '2026-12-07T10:02:00.000Z'
        }
      ]
    })
    const advFail = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(advFail.outcome).toBe('gate-failed')

    // Even if round-1 PASS was appended last in array, round 2 gate must reject it
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.review!.verdicts = [
        draft.pipelineRun!.stages.review!.verdicts[1]!,
        draft.pipelineRun!.stages.review!.verdicts[0]!
      ]
    })
    const advStillFail = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(advStillFail.outcome).toBe('gate-failed')
  })

  it('S4 & X2: blocks dirty check verdicts, returns commit-first on dirty reviewer gate, and rejects newly tainted verdict sessions', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)
    const check1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'review' },
      ORCH_CALLER
    )
    if (!check1.ok) {
      throw new Error('expected ok')
    }

    // X2: Check session edits working tree and calls recordVerdict in same turn before finishTurn runs
    h.gitDirty.set(h.apiDir, true)
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'edited & passed', findingKeys: [] },
        { agentSessionId: check1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'verdict_from_author' })
    expect(h.getWorkstream().pipelineRun?.stages.review?.sessions[0]?.taintedAsAuthor).toBe(true)

    // Clean working tree and launch a fresh check2 session that cleanly records PASS
    h.gitDirty.set(h.apiDir, false)
    const check2 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'clean review' },
      ORCH_CALLER
    )
    if (!check2.ok) {
      throw new Error('expected ok')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'pass', summary: 'clean pass', findingKeys: [] },
      { agentSessionId: check2.binding.sessionId }
    )

    // S4: Uncommitted changes after PASS -> reviewer gate returns commit-first instead of passing
    h.gitDirty.set(h.apiDir, true)
    const dirtyAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(dirtyAdv.outcome).toBe('gate-failed')
    if (dirtyAdv.outcome !== 'gate-failed') {
      throw new Error('expected gate-failed')
    }
    expect(dirtyAdv.gateResults[0]?.status).toBe('commit-first')

    // Busy member -> returns member-busy
    h.gitDirty.set(h.apiDir, false)
    h.busyMembers.add(MEMBER_API)
    const busyAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(busyAdv.outcome).toBe('gate-failed')
    if (busyAdv.outcome !== 'gate-failed') {
      throw new Error('expected gate-failed')
    }
    expect(busyAdv.gateResults[0]?.status).toBe('member-busy')

    // X2: If check2 later becomes an author (e.g., finishTurn records authorship after verdict), evaluateReviewerGate refuses it
    h.busyMembers.delete(MEMBER_API)
    await h.mutateWorkstream((draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: check2.binding.sessionId,
            agent: 'claude',
            model: 'claude-sonnet-4-5',
            family: 'claude',
            attributed: true,
            recordedAt: '2026-12-07T10:03:00.000Z'
          }
        ]
      }
    })
    const taintedAdv = await h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)
    expect(taintedAdv.outcome).toBe('gate-failed')
    if (taintedAdv.outcome !== 'gate-failed') {
      throw new Error('expected gate-failed')
    }
    expect(taintedAdv.gateResults[0]?.status).toBe('failed')
  })

  it('X2: blocks same-turn check session that commits with clean tree and taints binding', async () => {
    const h = createHarness({ liaisonEnabled: false })
    cleanups.push(h.cleanup)

    await h.pipelines.apply('ws_1', { pipelineId: 'bug-fix', startStageId: 'review' }, USER_CALLER)
    const check1 = await h.pipelines.launchSession(
      'ws_1',
      { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'review' },
      ORCH_CALLER
    )
    if (!check1.ok) {
      throw new Error('expected ok')
    }

    // Check edits & commits in the same turn (tree stays clean, HEAD advances)
    h.gitDirty.set(h.apiDir, false)
    h.gitHeads.set(h.apiDir, 'head_api_committed_by_check')
    await expect(
      h.pipelines.recordVerdict(
        'ws_1',
        { verdict: 'pass', summary: 'committed and approved', findingKeys: [] },
        { agentSessionId: check1.binding.sessionId }
      )
    ).rejects.toMatchObject({ reason: 'verdict_from_author' })

    const afterRefusal = h.getWorkstream()
    expect(afterRefusal.pipelineRun?.stages.review?.sessions[0]?.taintedAsAuthor).toBe(true)
    expect(
      afterRefusal.activity.some(
        (a) => a.kind === 'stage-verdict-refused' && a.summary.includes('HEAD moved')
      )
    ).toBe(true)
  })
})
