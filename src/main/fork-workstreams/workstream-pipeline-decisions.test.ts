import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  applyStageDecisionOutcome,
  optionsForStageDecision
} from '../../shared/fork-workstreams/pipeline-decision-outcomes'
import { DEFAULT_STAGE_LIMITS } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineRun,
  PipelineStage,
  StageDecisionMeta,
  StageRunState,
  StageSessionBinding
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import { buildStageDecisionQuestion } from './pipeline-stage-helpers'
import { createHarness, makeStage, ORCH_CALLER, USER_CALLER } from './pipeline-test-harness'
import { withdrawDecisionsInDraft } from './workstream-decision-ledger-edits'
import type { WorkstreamStageHooks } from './workstream-decisions'
import {
  AS_LIAISON,
  AS_USER,
  LIAISON,
  createDecisionTestEnv,
  paneKey,
  seededDecision,
  workstream,
  type DecisionTestEnv
} from './workstream-decision-test-harness'

describe('pipeline stage decisions', () => {
  let env: DecisionTestEnv

  beforeEach(async () => {
    env = await createDecisionTestEnv()
  })

  afterEach(() => {
    env.teardown()
  })

  function stageMeta(overrides: Partial<StageDecisionMeta> = {}): StageDecisionMeta {
    return {
      kind: 'attempts-exhausted',
      pipelineRunId: 'prun_1',
      stageId: 'implement',
      round: 1,
      sessionId: null,
      skill: null,
      degradedFrom: [],
      memberKeys: ['worktree:wt1'],
      ...overrides
    }
  }

  function stageFixture(id: string, required: boolean): PipelineStage {
    return {
      id,
      name: id,
      skill: null,
      prompt: 'Stage prompt',
      interactive: false,
      cast: null,
      continueSession: false,
      gate: { kind: 'orchestrator' },
      rounds: null,
      inputs: [],
      outputs: [],
      handoffTemplate: null,
      handoffApproval: false,
      skipConditions: [],
      required,
      limits: { ...DEFAULT_STAGE_LIMITS }
    }
  }

  function runWithId(id: string, stages: PipelineStage[] = []): PipelineRun {
    return {
      id,
      pipelineId: 'feature',
      definition: {
        id: 'feature',
        name: 'Feature',
        description: '',
        defaultFor: ['task'],
        stages
      },
      status: 'running',
      currentStageId: 'implement',
      stages: {},
      orchestratorUnresponsiveSince: null,
      rewakeSentAt: null,
      appliedAt: '2026-12-03T10:00:00.000Z',
      updatedAt: '2026-12-03T10:00:00.000Z'
    }
  }

  it('files pipeline decisions without assertRole and dedupes only unsettled matches', async () => {
    const meta = stageMeta()
    const first = await env.decisions.fileForPipeline('ws1', {
      question: 'Gate failed 3 times. Keep trying?',
      options: [
        { id: 'keep-trying', label: 'Keep trying' },
        { id: 'stop', label: 'Stop' }
      ],
      stage: meta
    })
    expect(first.decision.source.kind).toBe('pipeline')
    expect(first.decision.source.requestId).toMatch(/^pipeline:/)
    expect(first.decision.stage).toEqual(meta)

    const dup = await env.decisions.fileForPipeline('ws1', {
      question: 'Gate failed 3 times. Keep trying?',
      options: [
        { id: 'keep-trying', label: 'Keep trying' },
        { id: 'stop', label: 'Stop' }
      ],
      stage: meta
    })
    expect(dup.decision.id).toBe(first.decision.id)
    expect(env.store.decisions).toHaveLength(1)

    await env.decisions.pass({ decisionId: first.decision.id }, AS_LIAISON)
    await env.decisions.answer(
      { id: 'ws1', decisionId: first.decision.id, optionId: 'keep-trying' },
      AS_USER
    )
    const afterSettled = await env.decisions.fileForPipeline('ws1', {
      question: 'Gate failed 3 more times. Keep trying?',
      options: [
        { id: 'keep-trying', label: 'Keep trying' },
        { id: 'stop', label: 'Stop' }
      ],
      stage: meta
    })
    expect(afterSettled.decision.id).not.toBe(first.decision.id)
    expect(env.store.decisions).toHaveLength(2)
  })

  it('refuses liaison settlement when floor is required-stage', async () => {
    const { decision } = await env.decisions.fileForPipeline('ws1', {
      question: 'Skip required stage?',
      options: [
        { id: 'skip', label: 'Skip' },
        { id: 'keep', label: 'Keep' }
      ],
      floor: 'required-stage',
      stage: stageMeta({ kind: 'stage-skip' })
    })
    expect(decision.state).toBe('waiting-on-you')

    await expect(
      env.decisions.settle(
        {
          id: 'ws1',
          decisionId: decision.id,
          optionId: 'skip',
          precedentId: 'any'
        },
        AS_LIAISON
      )
    ).rejects.toMatchObject({ reason: 'decision_on_floor' })
  })

  it('skips the batch window when skipBatchWindow is true and withdraws on worker resolution', async () => {
    const { decision } = await env.decisions.fileForPipeline('ws1', {
      question: 'Allow npm install?',
      options: [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' }
      ],
      floor: 'required-stage',
      stage: stageMeta({ kind: 'unanswered-question', sessionId: 'worker_q1' }),
      skipBatchWindow: true,
      workerSessionId: 'worker_q1'
    })

    expect(decision.batchId).toBeNull()
    expect(env.timers.filter((t) => !t.cancelled)).toHaveLength(0)
    expect(env.notices.map((n) => n.notificationId)).toEqual([`ask-pending-${decision.askId}`])

    await env.decisions.withdrawForWorker('worker_q1')
    expect(env.byId(decision.id)).toMatchObject({
      state: 'settled',
      retired: true,
      settlement: { withdrawn: true }
    })
    expect(env.dismissed).toEqual([`ask-pending-${decision.askId}`])
  })

  it('withdrawDecisionsInDraft only settles matching unsettled decisions with withdrawn: true', () => {
    const draft = workstream({
      decisions: [
        seededDecision(1, {
          id: 'dec_open',
          state: 'waiting-on-you',
          askId: 'ask_1',
          batchId: 'batch_1',
          settlement: null,
          stage: stageMeta({ pipelineRunId: 'prun_old' })
        }),
        seededDecision(2, {
          id: 'dec_already_settled',
          state: 'settled',
          retired: false,
          stage: stageMeta({ pipelineRunId: 'prun_old' })
        })
      ]
    })

    const withdrawn = withdrawDecisionsInDraft(
      draft,
      (d) => d.stage?.pipelineRunId === 'prun_old',
      'Withdrawn: pipeline switched',
      '2026-12-03T10:05:00.000Z'
    )

    expect(withdrawn).toEqual([{ decisionId: 'dec_open', askId: 'ask_1', batchId: 'batch_1' }])
    expect(draft.decisions?.[0]).toMatchObject({
      state: 'settled',
      askId: null,
      retired: true,
      settlement: { withdrawn: true, text: 'Withdrawn: pipeline switched' }
    })
    expect(draft.decisions?.[1]).toMatchObject({
      state: 'settled',
      retired: false
    })
    expect(draft.decisions?.[1]?.settlement?.withdrawn).toBeUndefined()
  })

  it('runs stageHooks inside settle, settleFromUser, and reopen mutations and enforces reopen guards', async () => {
    env.store.pipelineRun = runWithId('prun_1')
    const log: string[] = []
    const hooks: WorkstreamStageHooks<{ tag: string }> = {
      onSettled: (draft, decision, choice) => {
        log.push(`in-mutate-settled:${decision.id}:${choice.optionId}`)
        if (draft.pipelineRun) {
          draft.pipelineRun.updatedAt = 'settled-in-tx'
        }
        return [{ tag: `settled:${decision.id}` }]
      },
      onReopened: (draft, decision, previous, corrected) => {
        log.push(`in-mutate-reopened:${decision.id}:${previous.optionId}->${corrected.optionId}`)
        if (draft.pipelineRun) {
          draft.pipelineRun.updatedAt = 'reopened-in-tx'
        }
        return [{ tag: `reopened:${decision.id}` }]
      },
      runEffects: async (_id, effects) => {
        log.push(`post-commit:${effects.map((e) => e.tag).join(',')}`)
      }
    }
    env.decisions.setStageHooks(hooks)

    const { decision: d1 } = await env.decisions.fileForPipeline('ws1', {
      question: 'Approve stage?',
      options: [
        { id: 'approve', label: 'Approve' },
        { id: 'send-back', label: 'Send back' }
      ],
      floor: 'required-stage',
      stage: stageMeta({ kind: 'stage-approval', pipelineRunId: 'prun_1' })
    })
    await env.decisions.answer({ id: 'ws1', decisionId: d1.id, optionId: 'approve' }, AS_USER)
    expect(env.store.pipelineRun?.updatedAt).toBe('settled-in-tx')
    expect(log).toEqual([`in-mutate-settled:${d1.id}:approve`, `post-commit:settled:${d1.id}`])

    const precedent = await env.userAnswered('Precedent?')
    const { decision: d2 } = await env.decisions.fileForPipeline('ws1', {
      question: 'Allow more rounds?',
      options: [
        { id: 'helper', label: 'More rounds' },
        { id: 'stop', label: 'Stop' }
      ],
      stage: stageMeta({ kind: 'round-cap', pipelineRunId: 'prun_1', stageId: 'review' })
    })
    await env.decisions.settle(
      { id: 'ws1', decisionId: d2.id, optionId: 'helper', precedentId: precedent.id },
      AS_LIAISON
    )
    expect(log).toContain(`in-mutate-settled:${d2.id}:helper`)
    expect(log).toContain(`post-commit:settled:${d2.id}`)

    env.store.decisions = env.store.decisions?.map((d) =>
      d.id === d1.id ? { ...d, retired: true } : d
    )
    await env.decisions.reopen({ id: 'ws1', decisionId: d1.id, optionId: 'send-back' }, AS_USER)
    expect(env.store.pipelineRun?.updatedAt).toBe('reopened-in-tx')
    expect(log).toContain(`in-mutate-reopened:${d1.id}:approve->send-back`)
    expect(log).toContain(`post-commit:reopened:${d1.id}`)

    const { decision: d3 } = await env.decisions.fileForPipeline('ws1', {
      question: 'Withdraw me',
      options: [{ id: 'approve', label: 'Approve' }],
      stage: stageMeta({ kind: 'handoff-approval', pipelineRunId: 'prun_1', stageId: 'qa' }),
      workerSessionId: 'w_withdrawn'
    })
    await env.decisions.withdrawForWorker('w_withdrawn')
    await expect(
      env.decisions.reopen({ id: 'ws1', decisionId: d3.id, optionId: 'approve' }, AS_USER)
    ).rejects.toMatchObject({ reason: 'decision_state' })

    env.store.pipelineRun = runWithId('prun_2')
    await expect(
      env.decisions.reopen({ id: 'ws1', decisionId: d1.id, optionId: 'approve' }, AS_USER)
    ).rejects.toMatchObject({ reason: 'decision_state' })
  })

  it('derives required-stage floor for round-cap and stage-skip on a required stage even when floor is omitted', async () => {
    env.store.pipelineRun = runWithId('prun_1', [
      stageFixture('implement', true),
      stageFixture('polish', false)
    ])

    const { decision: roundCap } = await env.decisions.fileForPipeline('ws1', {
      question: 'Round cap hit on required stage?',
      options: [
        { id: 'more-rounds', label: 'More rounds' },
        { id: 'stop', label: 'Stop' }
      ],
      stage: stageMeta({ kind: 'round-cap', pipelineRunId: 'prun_1', stageId: 'implement' })
    })
    expect(roundCap.floor).toBe('required-stage')
    expect(roundCap.state).toBe('waiting-on-you')
    expect(roundCap.askId).not.toBeNull()
    expect(env.registry.live()).toContainEqual(
      expect.objectContaining({ askId: roundCap.askId, paneKey: paneKey(LIAISON) })
    )
    expect(env.signals).toEqual([])
    await expect(
      env.decisions.settle(
        { id: 'ws1', decisionId: roundCap.id, optionId: 'more-rounds', precedentId: 'any' },
        AS_LIAISON
      )
    ).rejects.toMatchObject({ reason: 'decision_on_floor' })

    const { decision: stageSkip } = await env.decisions.fileForPipeline('ws1', {
      question: 'Skip required stage?',
      options: [
        { id: 'skip', label: 'Skip' },
        { id: 'keep', label: 'Keep' }
      ],
      stage: stageMeta({ kind: 'stage-skip', pipelineRunId: 'prun_1', stageId: 'implement' })
    })
    expect(stageSkip.floor).toBe('required-stage')
    expect(stageSkip.state).toBe('waiting-on-you')
    expect(stageSkip.askId).not.toBeNull()
    await expect(
      env.decisions.settle(
        { id: 'ws1', decisionId: stageSkip.id, optionId: 'skip', precedentId: 'any' },
        AS_LIAISON
      )
    ).rejects.toMatchObject({ reason: 'decision_on_floor' })

    const { decision: optionalRoundCap } = await env.decisions.fileForPipeline('ws1', {
      question: 'Round cap hit on optional stage?',
      options: [
        { id: 'more-rounds', label: 'More rounds' },
        { id: 'stop', label: 'Stop' }
      ],
      stage: stageMeta({ kind: 'round-cap', pipelineRunId: 'prun_1', stageId: 'polish' })
    })
    expect(optionalRoundCap.floor).toBeNull()
    expect(optionalRoundCap.state).toBe('awaiting-liaison')
    expect(optionalRoundCap.askId).toBeNull()
  })

  function sessionBinding(sessionId: string, endedAt: string | null = null): StageSessionBinding {
    return {
      sessionId,
      role: 'work',
      memberKey: null,
      hostId: 'local',
      surface: 'chat',
      agent: 'claude',
      model: null,
      family: null,
      castReason: 'default',
      round: 1,
      relaunchOf: null,
      taintedAsAuthor: false,
      startedAt: '2026-12-03T10:00:00.000Z',
      endedAt
    }
  }

  function stageState(
    overrides: { [K in keyof StageRunState]?: StageRunState[K] } = {}
  ): StageRunState {
    return {
      stageId: 'implement',
      status: 'open',
      round: 1,
      attempts: 0,
      relaunches: 0,
      consecutiveCheckErrors: 0,
      extraRounds: 0,
      extraAttempts: 0,
      extraRelaunches: 0,
      castOverrides: {},
      allowPromptOnly: false,
      startingCommitByMember: {},
      sessions: [],
      rounds: [],
      verdicts: [],
      gateResults: [],
      gateRun: null,
      checkWrittenPaths: {},
      declaredTest: null,
      lockedTest: null,
      reproTestModifiedByFix: false,
      outputs: {},
      handoffNote: null,
      passedBy: null,
      skippedBy: null,
      skipReason: null,
      openedAt: '2026-12-03T10:00:00.000Z',
      finishedAt: null,
      ...overrides
    }
  }

  it('warns on a stage-skip decision naming only the live sessions it will stop', async () => {
    const stage = { ...stageFixture('implement', true), name: 'Implement' }
    const state = stageState({
      sessions: [
        sessionBinding('sess_live_1'),
        sessionBinding('sess_done', '2026-12-03T10:30:00.000Z'),
        sessionBinding('sess_live_2'),
        sessionBinding('sess_live_1')
      ]
    })
    const question = buildStageDecisionQuestion({ kind: 'stage-skip', stage, state })
    expect(question).toBe(
      'Skip Implement? Reason: requested by orchestrator. Warning: skipping will stop 2 live workers (sess_live_1, sess_live_2).'
    )
    expect(
      optionsForStageDecision('stage-skip', { liveSessionIds: ['sess_live_1', 'sess_live_2'] })
    ).toEqual([
      { id: 'skip', label: 'Skip stage and stop 2 live workers' },
      { id: 'keep', label: 'Keep stage' }
    ])

    env.store.pipelineRun = runWithId('prun_1', [stage])
    const { decision } = await env.decisions.fileForPipeline('ws1', {
      question,
      options: optionsForStageDecision('stage-skip', {
        liveSessionIds: ['sess_live_1', 'sess_live_2']
      }),
      stage: stageMeta({ kind: 'stage-skip', pipelineRunId: 'prun_1', stageId: 'implement' })
    })
    expect(decision.question).toBe(question)
    expect(decision.floor).toBe('required-stage')
  })

  it('leaves the stage-skip question and options unchanged when no worker is live', () => {
    const stage = { ...stageFixture('implement', true), name: 'Implement' }
    const state = stageState({
      sessions: [sessionBinding('sess_done', '2026-12-03T10:30:00.000Z')]
    })
    expect(buildStageDecisionQuestion({ kind: 'stage-skip', stage, state })).toBe(
      'Skip Implement? Reason: requested by orchestrator'
    )
    expect(buildStageDecisionQuestion({ kind: 'stage-skip', stage, state: stageState() })).toBe(
      'Skip Implement? Reason: requested by orchestrator'
    )
    expect(optionsForStageDecision('stage-skip')).toEqual([
      { id: 'skip', label: 'Skip stage' },
      { id: 'keep', label: 'Keep stage' }
    ])
    expect(optionsForStageDecision('stage-skip', { liveSessionIds: [] })).toEqual([
      { id: 'skip', label: 'Skip stage' },
      { id: 'keep', label: 'Keep stage' }
    ])
  })

  it('records the sessions actually live at skip settlement and preserves Keep', () => {
    const stage = { ...stageFixture('implement', true), name: 'Implement' }
    const oldSession = sessionBinding('sess_old')
    const state = stageState({ sessions: [oldSession] })
    const run = runWithId('prun_1', [stage])
    run.stages = { implement: state }
    const draft = workstream({ pipelineRun: run })
    const decision = seededDecision(99, {
      question: buildStageDecisionQuestion({ kind: 'stage-skip', stage, state }),
      options: optionsForStageDecision('stage-skip', { liveSessionIds: ['sess_old'] }),
      stage: stageMeta({ kind: 'stage-skip', pipelineRunId: 'prun_1', stageId: 'implement' })
    })
    oldSession.endedAt = '2026-12-03T10:30:00.000Z'
    const newSession = sessionBinding('sess_new')
    state.sessions.push(newSession)
    const skipped = applyStageDecisionOutcome(
      draft,
      decision,
      { optionId: 'skip', text: null },
      'user',
      '2026-12-03T11:00:00.000Z'
    )
    expect(skipped.stopSessionIds).toEqual(['sess_new'])
    expect(state.status).toBe('skipped')
    expect(oldSession.endedAt).toBe('2026-12-03T10:30:00.000Z')
    expect(newSession.endedAt).toBe('2026-12-03T11:00:00.000Z')
    const summary = draft.activity.at(-1)?.summary ?? ''
    expect(summary).toContain('sess_new')
    expect(summary).not.toContain('sess_old')

    const keepState = stageState({
      status: 'waiting-on-you',
      sessions: [sessionBinding('sess_live')]
    })
    const keepRun = runWithId('prun_1', [stage])
    keepRun.stages = { implement: keepState }
    const keepDraft = workstream({ pipelineRun: keepRun })
    const kept = applyStageDecisionOutcome(
      keepDraft,
      decision,
      { optionId: 'keep', text: null },
      'user',
      '2026-12-03T11:00:00.000Z'
    )
    expect(kept.stopSessionIds).toEqual([])
    expect(kept.openNextStageAfterStageId).toBeNull()
    expect(keepState.status).toBe('open')
    expect(keepState.sessions[0]?.endedAt).toBeNull()
    expect(kept.notifyOrchestratorText).toContain('declined')
  })

  async function skipProbeHarness(sessions: StageSessionBinding[]) {
    const h = createHarness()
    h.library.skip_probe = {
      id: 'skip_probe',
      filePath: '/tmp/skip-probe.yaml',
      rawYaml: '',
      valid: true,
      definition: {
        id: 'skip_probe',
        name: 'Skip probe',
        description: '',
        defaultFor: [],
        stages: [
          makeStage({ id: 'implement', name: 'Implement', required: true }),
          makeStage({ id: 'review', name: 'Review' })
        ]
      },
      issues: [],
      updatedAt: '2026-12-07T10:00:00.000Z'
    }
    await h.pipelines.apply('ws_1', { pipelineId: 'skip_probe' }, USER_CALLER)
    await h.mutateWorkstream((draft) => {
      draft.pipelineRun!.stages.implement!.sessions.push(...sessions)
    })
    return h
  }

  it('requestSkip files a warning card naming live workers, and Keep stops nothing', async () => {
    const h = await skipProbeHarness([
      sessionBinding('sess_live'),
      sessionBinding('sess_done', '2026-12-03T10:30:00.000Z'),
      sessionBinding('sess_live')
    ])
    try {
      const res = await h.pipelines.requestSkip('ws_1', { reason: 'docs only' }, ORCH_CALLER)
      const decision = res.decision
      if (!decision) {
        throw new Error('expected a stage-skip decision')
      }
      expect(decision.question).toContain('Warning: skipping will stop 1 live worker (sess_live)')
      expect(decision.options).toEqual([
        { id: 'skip', label: 'Skip stage and stop 1 live worker' },
        { id: 'keep', label: 'Keep stage' }
      ])

      await h.decisions.answer(
        { id: 'ws_1', decisionId: decision.id, optionId: 'keep' },
        { agentSessionId: null }
      )

      expect(h.stoppedSessions).not.toContain('sess_live')
      const state = h.getWorkstream().pipelineRun?.stages.implement
      expect(state?.sessions.find((s) => s.sessionId === 'sess_live')?.endedAt).toBeNull()
      expect(state?.status).toBe('open')
    } finally {
      h.cleanup()
    }
  })

  it('approving the warned skip stops only the sessions live at settlement', async () => {
    const h = await skipProbeHarness([
      sessionBinding('sess_live'),
      sessionBinding('sess_done', '2026-12-03T10:30:00.000Z')
    ])
    try {
      const res = await h.pipelines.requestSkip('ws_1', { reason: 'docs only' }, ORCH_CALLER)
      const decision = res.decision
      if (!decision) {
        throw new Error('expected a stage-skip decision')
      }
      expect(decision.question).toContain('(sess_live)')
      expect(decision.question).not.toContain('sess_done')

      await h.decisions.answer(
        { id: 'ws_1', decisionId: decision.id, optionId: 'skip' },
        { agentSessionId: null }
      )

      expect(h.stoppedSessions).toEqual(['sess_live'])
      const workstreamNow = h.getWorkstream()
      expect(workstreamNow.pipelineRun?.stages.implement?.status).toBe('skipped')
      expect(
        workstreamNow.pipelineRun?.stages.implement?.sessions.find(
          (s) => s.sessionId === 'sess_live'
        )?.endedAt
      ).not.toBeNull()
      expect(
        workstreamNow.activity.some(
          (entry) => entry.kind === 'stage-skipped' && entry.summary.includes('sess_live')
        )
      ).toBe(true)
    } finally {
      h.cleanup()
    }
  })

  it('requestSkip with no live worker files the plain question and options', async () => {
    const h = await skipProbeHarness([sessionBinding('sess_done', '2026-12-03T10:30:00.000Z')])
    try {
      const res = await h.pipelines.requestSkip('ws_1', { reason: 'docs only' }, ORCH_CALLER)
      const decision = res.decision
      if (!decision) {
        throw new Error('expected a stage-skip decision')
      }
      expect(decision.question).toBe('Skip Implement? Reason: docs only')
      expect(decision.options).toEqual([
        { id: 'skip', label: 'Skip stage' },
        { id: 'keep', label: 'Keep stage' }
      ])
    } finally {
      h.cleanup()
    }
  })

  it('treats reopening a stage decision with the identical option or text as a no-op', async () => {
    env.store.pipelineRun = runWithId('prun_1', [stageFixture('review', false)])
    const hookCalls: string[] = []
    env.decisions.setStageHooks({
      onSettled: () => [],
      onReopened: (_draft, decision) => {
        hookCalls.push(`onReopened:${decision.id}`)
        return [{ tag: decision.id }]
      },
      runEffects: async (_id, effects) => {
        hookCalls.push(`runEffects:${effects.length}`)
      }
    })

    const precedent = await env.userAnswered('Precedent?')
    const { decision: dOption } = await env.decisions.fileForPipeline('ws1', {
      question: 'Allow more rounds?',
      options: [
        { id: 'helper', label: 'More rounds' },
        { id: 'stop', label: 'Stop' }
      ],
      stage: stageMeta({ kind: 'round-cap', pipelineRunId: 'prun_1', stageId: 'review' })
    })
    await env.decisions.settle(
      { id: 'ws1', decisionId: dOption.id, optionId: 'helper', precedentId: precedent.id },
      AS_LIAISON
    )

    const beforeOption = structuredClone(env.byId(dOption.id))
    const activityLenBeforeOption = env.store.activity.length
    const signalsLenBeforeOption = env.signals.length

    const reopenedSameOption = await env.decisions.reopen(
      { id: 'ws1', decisionId: dOption.id, optionId: 'helper' },
      AS_USER
    )
    expect(reopenedSameOption.decision).toEqual(beforeOption)
    expect(env.byId(dOption.id)).toEqual(beforeOption)
    expect(env.byId(dOption.id).history).toEqual([])
    expect(env.byId(precedent.id).retired).toBe(false)
    expect(env.store.activity).toHaveLength(activityLenBeforeOption)
    expect(env.signals).toHaveLength(signalsLenBeforeOption)
    expect(hookCalls).toEqual([])

    const { decision: dText } = await env.decisions.fileForPipeline('ws1', {
      question: 'How should we proceed?',
      options: [{ id: 'stop', label: 'Stop' }],
      stage: stageMeta({ kind: 'attempts-exhausted', pipelineRunId: 'prun_1', stageId: 'review' })
    })
    await env.decisions.pass({ decisionId: dText.id }, AS_LIAISON)
    await env.decisions.answer({ id: 'ws1', decisionId: dText.id, text: 'fix the tests' }, AS_USER)

    const beforeText = structuredClone(env.byId(dText.id))
    const activityLenBeforeText = env.store.activity.length
    const signalsLenBeforeText = env.signals.length

    const reopenedSameText = await env.decisions.reopen(
      { id: 'ws1', decisionId: dText.id, text: 'fix the tests' },
      AS_USER
    )
    expect(reopenedSameText.decision).toEqual(beforeText)
    expect(env.byId(dText.id)).toEqual(beforeText)
    expect(env.byId(dText.id).history).toEqual([])
    expect(env.store.activity).toHaveLength(activityLenBeforeText)
    expect(env.signals).toHaveLength(signalsLenBeforeText)
    expect(hookCalls).toEqual([])
  })
})
