import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FEATURE_STARTER_YAML } from '../../shared/fork-workstreams/pipeline-starters'
import { parsePipelineYaml } from '../../shared/fork-workstreams/pipeline-yaml'
import type { WorkstreamStageLaunchParams } from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { createHarness, ORCH_CALLER, USER_CALLER } from './pipeline-test-harness'

const failedReview = {
  status: 'fail',
  summary: 'Missing recovery and compatibility cases',
  findingKeys: ['recovery', 'wire-compat']
} as const
const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup()
  }
})

async function openTechSpec(maxRounds: number | null = null) {
  const h = createHarness({ members: [] })
  cleanups.push(h.cleanup)
  const { definition, issues } = parsePipelineYaml('feature', FEATURE_STARTER_YAML)
  if (!definition) {
    throw new Error(JSON.stringify(issues))
  }
  const spec = definition.stages.find((stage) => stage.id === 'tech-spec')!
  if (maxRounds !== null) {
    spec.rounds = {
      mode: 'check-then-fix',
      max: maxRounds,
      stopOnNoProgress: true,
      check: { cast: null, skill: null, prompt: 'Review the spec.' },
      fix: { cast: null, skill: null, prompt: 'Revise the spec.' }
    }
  }
  h.library.feature!.definition = definition
  h.existingFiles.add(join(h.homeDir, 'tech.md'))
  await h.pipelines.apply('ws_1', { pipelineId: 'feature', startStageId: 'tech-spec' }, USER_CALLER)
  const launch = (role: WorkstreamStageLaunchParams['role'], relaunch = false) =>
    h.pipelines.launchSession('ws_1', { role, brief: role, relaunch }, ORCH_CALLER)
  const check = await launch('check')
  if (!check.ok) {
    throw new Error('Expected initial reviewer binding.')
  }
  const fail = () =>
    h.pipelines.recordVerdict(
      'ws_1',
      {
        verdict: failedReview.status,
        summary: failedReview.summary,
        findingKeys: [...failedReview.findingKeys]
      },
      { agentSessionId: check.binding.sessionId }
    )
  return { h, launch, fail, initialReviewer: check.binding.sessionId }
}

function pendingRevision(workstream: Workstream) {
  const decision = workstream.decisions?.findLast(
    (entry) => entry.stage?.kind === 'round-cap' && entry.state !== 'settled'
  )
  if (!decision) {
    throw new Error('Expected a pending reviewer decision.')
  }
  return decision
}

describe('Reviewer stage without configured rounds', () => {
  it.each(['pass', 'fail'] as const)(
    'allows one fix and fresh check only after owner approval (fresh verdict: %s)',
    async (verdict) => {
      const { h, launch, fail, initialReviewer } = await openTechSpec()
      await fail()
      const decision = pendingRevision(h.getWorkstream())
      expect(decision).toMatchObject({
        state: 'waiting-on-you',
        floor: 'required-stage',
        question: expect.stringContaining('No revision loop is configured'),
        options: [
          { id: 'more-rounds', label: 'Allow one revision' },
          { id: 'accept', label: 'Accept as-is' },
          { id: 'stop', label: 'Stop pipeline' }
        ]
      })
      expect(decision.question).not.toContain('hit 0 rounds')
      expect(h.getWorkstream().pipelineRun?.stages['tech-spec']).toMatchObject({
        status: 'waiting-on-you',
        verdicts: [failedReview],
        passedBy: null
      })
      await expect(h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)).resolves.toMatchObject({
        outcome: 'gate-failed'
      })
      await expect(launch('fix')).rejects.toMatchObject({ reason: 'round_check_required' })
      await expect(launch('check', true)).rejects.toMatchObject({ reason: 'round_check_required' })
      await expect(launch('work', true)).rejects.toMatchObject({ reason: 'round_check_required' })
      const choice = { id: 'ws_1', decisionId: decision.id, optionId: 'more-rounds' }
      await expect(
        h.decisions.settle(
          { ...choice, precedentId: 'standing-rule' },
          { agentSessionId: 'liaison_1' }
        )
      ).rejects.toMatchObject({ reason: 'decision_on_floor' })
      await h.decisions.answer(choice, { agentSessionId: null })
      expect(h.getWorkstream().pipelineRun?.stages['tech-spec']?.status).toBe('open')
      expect(h.launchedWorkers.map((worker) => worker.role)).toEqual(['check'])
      await expect(launch('check')).rejects.toMatchObject({ reason: 'round_check_required' })

      const reachedLaunch = Promise.withResolvers<void>()
      const finishLaunch = Promise.withResolvers<void>()
      h.setOnLaunchWorker(() => {
        reachedLaunch.resolve()
        return finishLaunch.promise
      })
      const firstFix = launch('fix')
      try {
        await Promise.race([reachedLaunch.promise, firstFix])
        await expect(launch('fix')).rejects.toMatchObject({ reason: 'stage_not_open' })
      } finally {
        finishLaunch.resolve()
      }
      await expect(firstFix).resolves.toMatchObject({
        ok: true,
        binding: { role: 'fix', round: 2, relaunchOf: null }
      })
      h.setOnLaunchWorker(null)
      await expect(launch('fix')).rejects.toMatchObject({ reason: 'round_check_required' })

      const revised = await launch('check')
      if (!revised.ok) {
        throw new Error('Expected fresh reviewer binding.')
      }
      expect(revised.binding).toMatchObject({ role: 'check', round: 2, relaunchOf: null })
      await expect(launch('check')).rejects.toMatchObject({ reason: 'round_check_required' })
      await expect(
        h.pipelines.recordVerdict(
          'ws_1',
          { verdict: 'pass', summary: 'Old review cannot pass revision', findingKeys: [] },
          { agentSessionId: initialReviewer }
        )
      ).rejects.toMatchObject({ reason: 'round_check_required' })
      await h.pipelines.recordVerdict(
        'ws_1',
        {
          verdict,
          summary: 'Fresh review',
          findingKeys: verdict === 'fail' ? ['remaining-issue'] : []
        },
        { agentSessionId: revised.binding.sessionId }
      )
      expect(h.getWorkstream().pipelineRun?.stages['tech-spec']).toMatchObject({
        relaunches: 0,
        passedBy: null,
        verdicts: [failedReview, { status: verdict, summary: 'Fresh review', round: 2 }]
      })
      if (verdict === 'fail') {
        expect(pendingRevision(h.getWorkstream())).toMatchObject({
          stage: { round: 2 },
          state: 'waiting-on-you'
        })
        await expect(launch('fix')).rejects.toMatchObject({ reason: 'round_check_required' })
      } else {
        await expect(h.pipelines.requestAdvance('ws_1', {}, ORCH_CALLER)).resolves.toMatchObject({
          outcome: 'needs-decision',
          decision: { stage: { kind: 'handoff-approval' } }
        })
      }
    }
  )

  it.each(['accept', 'stop'])(
    'honors explicit %s without launching a revision',
    async (optionId) => {
      const { h, fail } = await openTechSpec()
      await fail()
      await h.decisions.answer(
        { id: 'ws_1', decisionId: pendingRevision(h.getWorkstream()).id, optionId },
        { agentSessionId: null }
      )
      const run = h.getWorkstream().pipelineRun
      expect(h.launchedWorkers.map((worker) => worker.role)).toEqual(['check'])
      expect(run?.stages['tech-spec']?.verdicts).toMatchObject([failedReview])
      if (optionId === 'accept') {
        expect(run?.currentStageId).toBe('implement')
        expect(run?.stages['tech-spec']?.passedBy).toBe('accepted')
      } else {
        expect(run?.status).toBe('stopped')
        expect(run?.stages['tech-spec']?.passedBy).toBeNull()
      }
    }
  )

  it('does not honor a liaison revision on an old un-floored decision', async () => {
    const { h, launch, fail } = await openTechSpec()
    await fail()
    const decision = pendingRevision(h.getWorkstream())
    await h.mutateWorkstream((draft) => {
      const legacy = draft.decisions!.find((entry) => entry.id === decision.id)!
      legacy.floor = null
      legacy.state = 'awaiting-liaison'
      legacy.askId = null
      legacy.batchId = null
    })
    const choice = { id: 'ws_1', decisionId: decision.id, optionId: 'more-rounds' }
    await expect(
      h.decisions.settle(
        { ...choice, precedentId: 'standing-rule' },
        { agentSessionId: 'liaison_1' }
      )
    ).rejects.toMatchObject({ reason: 'decision_on_floor' })
    await expect(launch('fix')).rejects.toMatchObject({ reason: 'round_check_required' })
    await h.decisions.pass({ id: 'ws_1', decisionId: decision.id }, { agentSessionId: 'liaison_1' })
    await h.decisions.answer(choice, { agentSessionId: null })
    await expect(launch('fix')).resolves.toMatchObject({
      ok: true,
      binding: { role: 'fix', round: 2 }
    })
  })

  it('recovers the same owner decision after interruption between verdict and ask', async () => {
    const { h, fail } = await openTechSpec()
    vi.spyOn(h.registry, 'register').mockRejectedValueOnce(new Error('ask interrupted'))
    await expect(fail()).rejects.toThrow('ask interrupted')
    expect(h.getWorkstream().pipelineRun?.stages['tech-spec']).toMatchObject({
      status: 'waiting-on-you',
      verdicts: [failedReview]
    })
    await h.pipelines.start()
    const recovered = pendingRevision(h.getWorkstream())
    expect(recovered).toMatchObject({
      state: 'waiting-on-you',
      floor: 'required-stage',
      question: expect.stringContaining('No revision loop is configured'),
      stage: { round: 1 }
    })
    await h.pipelines.start()
    expect(
      h
        .getWorkstream()
        .decisions?.filter((decision) => decision.stage?.kind === 'round-cap')
        .map((decision) => decision.id)
    ).toEqual([recovered.id])
  })

  it('preserves the configured positive round cap and revision budget', async () => {
    const { h, launch, fail } = await openTechSpec(2)
    await fail()
    expect(
      h.getWorkstream().decisions?.some((decision) => decision.stage?.kind === 'round-cap') ?? false
    ).toBe(false)
    await expect(launch('fix')).resolves.toMatchObject({ ok: true, binding: { round: 1 } })
    const check2 = await launch('check')
    if (!check2.ok) {
      throw new Error('Expected second configured reviewer binding.')
    }
    await h.pipelines.recordVerdict(
      'ws_1',
      { verdict: 'fail', summary: 'Second finding', findingKeys: ['another'] },
      { agentSessionId: check2.binding.sessionId }
    )
    const decision = pendingRevision(h.getWorkstream())
    expect(decision).toMatchObject({
      question: expect.stringContaining('Tech spec hit 2 rounds'),
      floor: null,
      options: expect.arrayContaining([{ id: 'more-rounds', label: 'Allow 1 more round' }])
    })
    await expect(launch('fix')).rejects.toMatchObject({ reason: 'round_check_required' })
    await h.decisions.pass({ id: 'ws_1', decisionId: decision.id }, { agentSessionId: 'liaison_1' })
    await h.decisions.answer(
      { id: 'ws_1', decisionId: decision.id, optionId: 'more-rounds' },
      { agentSessionId: null }
    )
    await expect(launch('fix')).resolves.toMatchObject({ ok: true, binding: { round: 2 } })
    expect(h.getWorkstream().pipelineRun?.stages['tech-spec']?.extraRounds).toBe(1)
  })
})
