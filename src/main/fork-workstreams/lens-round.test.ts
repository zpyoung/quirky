import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { recordLensReport, relaunchLens, startLensRound } from './lens-round'
import {
  currentRoundOf,
  LENSES,
  makeFinding,
  makeReport,
  reportFor,
  runtimeCtx,
  seedRun,
  sessionOf,
  signalKinds,
  startInput,
  startRound,
  type Harness
} from './lens-round-test-fixtures'
import { createHarness, ORCH_CALLER, USER_CALLER } from './pipeline-test-harness'

let h: Harness

beforeEach(async () => {
  h = createHarness()
  await seedRun(h)
})

afterEach(() => h.cleanup())

function reviewState() {
  return h.getWorkstream().pipelineRun!.stages['review']!
}

function ledgerIds(): string[] {
  return (h.getWorkstream().rulingsLedger ?? []).map((entry) => entry.finding.id)
}

describe('startLensRound', () => {
  it('launches one read-only check session per lens and returns a running record', async () => {
    const record = await startRound(h)

    expect(h.launchedWorkers).toHaveLength(2)
    expect(h.launchedWorkers.every((w) => w.role === 'check' && w.readOnly)).toBe(true)
    expect(Object.keys(record.lenses)).toEqual(['correctness', 'safety'])
    for (const lens of Object.values(record.lenses)) {
      expect(lens).toMatchObject({ status: 'running', relaunches: 0, report: null })
      expect(lens.sessionId).toMatch(/_check_/)
    }
    expect(record).toMatchObject({ round: 1, mode: 'full', rulingsComplete: false, fixPackets: [] })
  })

  it('persists the record and binds each lens session as a check binding in one commit', async () => {
    const record = await startRound(h)

    const state = reviewState()
    expect(state.review?.rounds).toEqual([record])
    const bound = state.sessions.filter((s) => s.role === 'check').map((s) => s.sessionId)
    expect(bound.sort()).toEqual(
      Object.values(record.lenses)
        .map((l) => l.sessionId!)
        .sort()
    )
  })

  it('resolves a different-family cast against the authors of the range', async () => {
    await startRound(h)

    expect(h.launchedWorkers.map((w) => w.agent)).toEqual(['codex', 'codex'])
  })

  it('puts the lens prompt, depth, prefix, range and criteria verbatim into each brief', async () => {
    await startRound(h)

    const brief = h.launchedWorkers.find((w) => w.brief.includes('Safety'))!.brief
    expect(brief).toContain('Hunt for unsafe behavior.')
    expect(brief).toContain('depth: deep')
    expect(brief).toContain('"S"')
    expect(brief).toContain('git diff base_sha..head_sha')
    expect(brief).toContain('CRITERIA: every endpoint validates input.')
  })

  it('lists dismissed findings with original ids and reasons, but no implementer or orchestrator text', async () => {
    await h.mutateWorkstream((draft) => {
      draft.rulingsLedger = [
        {
          finding: makeFinding('C7', 'correctness', { title: 'Off by one' }),
          ruling: {
            findingId: 'C7',
            decision: 'reject',
            effectiveSeverity: null,
            reason: 'intended wraparound',
            by: 'orchestrator',
            at: 'T'
          },
          stageId: 'review',
          origin: 'review',
          firstRound: 1,
          lastSeenRound: 1,
          seenInRounds: [1],
          vetoedAt: null
        }
      ]
      const state = draft.pipelineRun!.stages['review']!
      state.handoffNote = 'IMPLEMENTER_REPORT_TEXT'
      state.review!.rounds.push({
        round: 0,
        mode: 'full',
        rangeBase: 'x',
        rangeHead: 'y',
        lenses: {},
        rulingsComplete: true,
        fixPackets: [
          {
            id: 'p0',
            findingIds: [],
            scopeFiles: [],
            acceptance: [],
            brief: 'ORCHESTRATOR_REASONING_TEXT',
            memberKey: 'm',
            record: {
              status: 'merged',
              attempt: 1,
              base: null,
              headAtDispatch: null,
              worktreePath: null,
              branch: null,
              sessionId: null,
              treeHash: null,
              commit: null,
              mergeCommit: null,
              heldBy: [],
              stopReason: null,
              reworkRulings: [],
              waitingForSlotSince: null,
              degraded: null
            }
          }
        ]
      })
    })

    await startRound(h, { round: 2 })

    for (const worker of h.launchedWorkers) {
      expect(worker.brief).toContain('C7: Off by one')
      expect(worker.brief).toContain('intended wraparound')
      expect(worker.brief).not.toContain('IMPLEMENTER_REPORT_TEXT')
      expect(worker.brief).not.toContain('ORCHESTRATOR_REASONING_TEXT')
    }
  })

  it('gives a closure lens only its own still-open accepted findings to verify', async () => {
    const accepted = (id: string, lensId: string) => ({
      finding: makeFinding(id, lensId, { title: `Open ${id}` }),
      ruling: {
        findingId: id,
        decision: 'accept' as const,
        effectiveSeverity: null,
        reason: 'real',
        by: 'orchestrator',
        at: 'T'
      },
      stageId: 'review',
      origin: 'review' as const,
      firstRound: 1,
      lastSeenRound: 1,
      seenInRounds: [1],
      vetoedAt: null
    })
    await h.mutateWorkstream((draft) => {
      draft.rulingsLedger = [accepted('C1', 'correctness'), accepted('S1', 'safety')]
    })

    await startRound(h, { round: 2, mode: 'closure' })

    const correctness = h.launchedWorkers.find((w) => w.brief.includes('"Correctness"'))!.brief
    const safety = h.launchedWorkers.find((w) => w.brief.includes('"Safety"'))!.brief
    expect(correctness).toContain('C1: Open C1')
    expect(correctness).not.toContain('S1: Open S1')
    expect(safety).toContain('S1: Open S1')
    expect(safety).not.toContain('C1: Open C1')
  })

  it('keeps a closure lens briefed on an accepted finding last seen several rounds ago', async () => {
    await h.mutateWorkstream((draft) => {
      draft.rulingsLedger = [
        {
          finding: makeFinding('C1', 'correctness', { title: 'Old open C1' }),
          ruling: {
            findingId: 'C1',
            decision: 'accept',
            effectiveSeverity: null,
            reason: 'real',
            by: 'orchestrator',
            at: 'T'
          },
          stageId: 'review',
          origin: 'review',
          firstRound: 1,
          lastSeenRound: 1,
          seenInRounds: [1],
          vetoedAt: null
        }
      ]
    })

    await startRound(h, { round: 3, mode: 'closure' })

    const correctness = h.launchedWorkers.find((w) => w.brief.includes('"Correctness"'))!.brief
    expect(correctness).toContain('C1: Old open C1')
  })

  it('launches nothing and files a decision when no agent fits the different-family rule', async () => {
    h.setEnabledAgents([
      { agent: 'claude', defaultModel: 'claude-sonnet-4-5', isStructuredNativeChat: true }
    ])

    await expect(startRound(h)).rejects.toMatchObject({ reason: 'lens_launch_failed' })

    expect(h.launchedWorkers).toHaveLength(0)
    expect(reviewState().review?.rounds).toEqual([])
    const decisions = h.getWorkstream().decisions
    if (!decisions) {
      throw new Error('expected workstream decisions')
    }
    expect(decisions.some((d) => d.stage?.kind === 'cast-fallback')).toBe(true)
  })

  it('stops already-launched sessions when a later launch fails', async () => {
    let launches = 0
    h.setOnLaunchWorker(() => {
      launches += 1
      if (launches === 2) {
        throw new Error('launcher down')
      }
    })

    await expect(startRound(h)).rejects.toThrow('launcher down')

    expect(h.stoppedSessions).toHaveLength(1)
    expect(reviewState().sessions).toEqual([])
  })

  it('refuses an empty or duplicated lens list', async () => {
    await expect(startRound(h, { lenses: [] })).rejects.toMatchObject({
      reason: 'lens_round_invalid'
    })
    await expect(startRound(h, { lenses: [LENSES[0]!, LENSES[0]!] })).rejects.toMatchObject({
      reason: 'lens_round_invalid'
    })
    expect(h.launchedWorkers).toHaveLength(0)
  })

  it('leaves persistence to the caller when no persist callback is given', async () => {
    const record = await startLensRound(runtimeCtx(h), startInput(h, { persist: undefined }))

    expect(Object.keys(record.lenses)).toHaveLength(2)
    expect(reviewState().review?.rounds).toEqual([])
  })
})

describe('recordLensReport', () => {
  beforeEach(async () => {
    await startRound(h)
  })

  it('refuses a caller that is not the lens session, leaving state unchanged', async () => {
    const before = h.getWorkstream()
    const report = makeReport('correctness', sessionOf(h, 'correctness'))

    await expect(
      recordLensReport(runtimeCtx(h), undefined, { report }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    await expect(
      recordLensReport(runtimeCtx(h), 'ws_1', { report }, { agentSessionId: 'stranger' })
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    await expect(
      recordLensReport(runtimeCtx(h), 'ws_1', { report }, { agentSessionId: null })
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    expect(h.getWorkstream()).toEqual(before)
  })

  it('refuses one lens session reporting for another lens', async () => {
    const report = makeReport('safety', sessionOf(h, 'correctness'))

    await expect(
      recordLensReport(
        runtimeCtx(h),
        undefined,
        { report },
        {
          agentSessionId: sessionOf(h, 'correctness')
        }
      )
    ).rejects.toMatchObject({ reason: 'lens_mismatch' })
  })

  it('refuses a lens session that is an author with verdict_from_author', async () => {
    const sessionId = sessionOf(h, 'correctness')
    await h.mutateWorkstream((draft) => {
      draft.authorship![Object.keys(draft.authorship!)[0]!]!.push({
        sessionId,
        agent: 'codex',
        model: null,
        family: 'openai',
        attributed: true,
        recordedAt: 'T'
      })
    })
    const before = currentRoundOf(h)

    await expect(
      reportFor(h, 'correctness', { findings: [makeFinding('C1', 'correctness')] })
    ).rejects.toMatchObject({ reason: 'verdict_from_author' })

    expect(currentRoundOf(h)).toEqual(before)
    expect(ledgerIds()).toEqual([])
  })

  it('marks the lens reported and merges its findings into the ledger', async () => {
    await reportFor(h, 'correctness', { findings: [makeFinding('C1', 'correctness')] })

    const lens = currentRoundOf(h).lenses['correctness']!
    expect(lens.status).toBe('reported')
    expect(lens.report?.findings.map((f) => f.id)).toEqual(['C1'])
    expect(h.getWorkstream().rulingsLedger).toMatchObject([
      { stageId: 'review', origin: 'review', firstRound: 1, seenInRounds: [1], ruling: null }
    ])
  })

  it('stores the caller session on the report regardless of what the lens wrote', async () => {
    await reportFor(h, 'correctness', { sessionId: 'forged' })

    expect(currentRoundOf(h).lenses['correctness']!.report?.sessionId).toBe(
      sessionOf(h, 'correctness')
    )
  })

  it('refuses findings outside the lens id prefix', async () => {
    await expect(
      reportFor(h, 'correctness', { findings: [makeFinding('S9', 'correctness')] })
    ).rejects.toMatchObject({ reason: 'finding_id_prefix' })

    expect(ledgerIds()).toEqual([])
    expect(currentRoundOf(h).lenses['correctness']!.status).toBe('running')
  })

  it('refuses a second report from a lens that already reported', async () => {
    await reportFor(h, 'correctness')

    await expect(reportFor(h, 'correctness')).rejects.toMatchObject({
      reason: 'lens_not_running'
    })
  })

  it('emits lens-reported for each report and the barrier signal only after every lens reported', async () => {
    await reportFor(h, 'correctness')
    expect(signalKinds(h)).toEqual(['stage-lens-reported'])

    await reportFor(h, 'safety')
    expect(signalKinds(h)).toEqual([
      'stage-lens-reported',
      'stage-lens-reported',
      'stage-round-ready-for-rulings'
    ])
    const subjects = h.signals.map((s) => s.signal.subject)
    expect(new Set(subjects).size).toBe(3)
  })

  it.each([
    ['not-reviewable', { status: 'not-reviewable' as const }],
    ['contested findings', { contestedCount: 1 }],
    ['near-total suppression', { suppressedCount: 9 }]
  ])('blocks the lens on %s and keeps its findings out of the ledger', async (_label, extra) => {
    await reportFor(h, 'correctness', {
      findings: [makeFinding('C1', 'correctness')],
      ...extra
    })

    expect(currentRoundOf(h).lenses['correctness']!.status).toBe('blocked')
    expect(ledgerIds()).toEqual([])
    expect(signalKinds(h)).toEqual(['stage-lens-reported', 'stage-lens-blocked'])
  })

  it('does not block on suppression below the count or ratio thresholds', async () => {
    await reportFor(h, 'correctness', { suppressedCount: 2 })
    await reportFor(h, 'safety', {
      findings: Array.from({ length: 10 }, (_, i) => makeFinding(`S${i + 1}`, 'safety')),
      suppressedCount: 3
    })

    expect(currentRoundOf(h).lenses['correctness']!.status).toBe('reported')
    expect(currentRoundOf(h).lenses['safety']!.status).toBe('reported')
  })

  it('never signals ready-for-rulings while a lens is blocked', async () => {
    await reportFor(h, 'correctness', { status: 'not-reviewable' })
    await reportFor(h, 'safety')

    expect(signalKinds(h)).not.toContain('stage-round-ready-for-rulings')
  })
})

describe('startLensRound with extra members', () => {
  const extraMembers = [
    {
      memberKey: 'worktree:wt-web',
      memberPath: '/tmp/web',
      rangeBase: 'web_base',
      rangeHead: 'web_head'
    }
  ]

  it('names every member range in the brief and opens each extra directory to the session', async () => {
    await startRound(h, { extraMembers })

    expect(h.launchedWorkers).toHaveLength(2)
    for (const worker of h.launchedWorkers) {
      expect(worker.brief).toContain('git diff base_sha..head_sha')
      expect(worker.brief).toContain('worktree:wt-web at /tmp/web: git diff web_base..web_head')
      expect(worker.additionalDirectories).toEqual(['/tmp/web'])
    }
  })

  it('stores the extra members on the round launch record', async () => {
    const record = await startRound(h, { extraMembers })

    expect(record.launch?.extraMembers).toEqual(extraMembers)
    expect(currentRoundOf(h).launch?.extraMembers).toEqual(extraMembers)
  })

  it('keeps every member when a lens is relaunched from the stored record', async () => {
    await startRound(h, { extraMembers })
    await reportFor(h, 'correctness', { status: 'not-reviewable' })

    await relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)

    const relaunched = h.launchedWorkers.at(-1)
    expect(relaunched?.additionalDirectories).toEqual(['/tmp/web'])
    expect(relaunched?.brief).toContain('git diff web_base..web_head')
  })

  it('launches with no extra directories when the round has a single member', async () => {
    await startRound(h)

    expect(h.launchedWorkers.every((w) => w.additionalDirectories.length === 0)).toBe(true)
  })
})

describe('relaunchLens', () => {
  beforeEach(async () => {
    await startRound(h)
  })

  async function blockCorrectness() {
    await reportFor(h, 'correctness', { status: 'not-reviewable' })
  }

  it('is orchestrator only', async () => {
    await blockCorrectness()

    await expect(
      relaunchLens(runtimeCtx(h), 'ws_1', { lensId: 'correctness' }, USER_CALLER)
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    await expect(
      relaunchLens(
        runtimeCtx(h),
        'ws_1',
        { lensId: 'correctness' },
        { agentSessionId: sessionOf(h, 'safety') }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
  })

  it('replaces a blocked lens session, spends one relaunch and ends the old binding', async () => {
    await blockCorrectness()
    const oldSession = sessionOf(h, 'correctness')

    await relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)

    const lens = currentRoundOf(h).lenses['correctness']!
    expect(lens).toMatchObject({ status: 'running', relaunches: 1, report: null })
    expect(lens.sessionId).not.toBe(oldSession)
    expect(reviewState().relaunches).toBe(1)
    expect(h.stoppedSessions).toContain(oldSession)
    const old = reviewState().sessions.find((s) => s.sessionId === oldSession)!
    expect(old.endedAt).not.toBeNull()
    expect(reviewState().sessions.find((s) => s.sessionId === lens.sessionId)?.relaunchOf).toBe(
      oldSession
    )
    expect(h.launchedWorkers.at(-1)).toMatchObject({ role: 'check', readOnly: true })
  })

  it('lets the round finish once the relaunched lens reports', async () => {
    await blockCorrectness()
    await reportFor(h, 'safety')
    await relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)

    await reportFor(h, 'correctness')

    expect(signalKinds(h).filter((k) => k === 'stage-round-ready-for-rulings')).toHaveLength(1)
  })

  it('refuses a lens that already reported or is still running with a live session', async () => {
    await reportFor(h, 'safety')

    await expect(
      relaunchLens(runtimeCtx(h), undefined, { lensId: 'safety' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'lens_already_reported' })
    await expect(
      relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'lens_still_running' })
    await expect(
      relaunchLens(runtimeCtx(h), undefined, { lensId: 'nope' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'lens_not_found' })
    expect(reviewState().relaunches).toBe(0)
  })

  it('relaunches a running lens whose session died', async () => {
    h.aliveSessions.delete(sessionOf(h, 'correctness'))

    await relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)

    expect(reviewState().relaunches).toBe(1)
  })

  it('files relaunches-exhausted once the stage budget is spent, and only once', async () => {
    for (let i = 0; i < 2; i += 1) {
      await blockCorrectness()
      await relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)
    }
    await blockCorrectness()

    await expect(
      relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'relaunches_exhausted' })
    await expect(
      relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'relaunches_exhausted' })

    const decisions = h.getWorkstream().decisions
    if (!decisions) {
      throw new Error('expected workstream decisions')
    }
    const filed = decisions.filter((d) => d.stage?.kind === 'relaunches-exhausted')
    expect(filed).toHaveLength(1)
    expect(reviewState().relaunches).toBe(2)
    expect(currentRoundOf(h).lenses['correctness']!.status).toBe('blocked')
  })

  async function restartedHarness(dropLaunch: boolean) {
    await blockCorrectness()
    const fresh = createHarness()
    await seedRun(fresh)
    await fresh.mutateWorkstream((draft) => {
      const round = structuredClone(currentRoundOf(h))
      if (dropLaunch) {
        round.launch = null
      }
      draft.pipelineRun!.stages['review']!.review!.rounds.push(round)
      draft.pipelineRun!.stages['review']!.sessions.push(...reviewState().sessions)
    })
    return fresh
  }

  it('relaunches after a restart from the launch inputs stored on the round', async () => {
    const fresh = await restartedHarness(false)

    await relaunchLens(runtimeCtx(fresh), undefined, { lensId: 'correctness' }, ORCH_CALLER)

    expect(fresh.launchedWorkers).toHaveLength(1)
    expect(fresh.launchedWorkers[0]!.brief).toContain('CRITERIA: every endpoint validates input.')
    expect(fresh.launchedWorkers[0]!.brief).toContain('depth: deep')
    fresh.cleanup()
  })

  it('needs `launch` for a round stored without launch inputs, and honors it as an override', async () => {
    const ws = h.getWorkstream()
    const fresh = await restartedHarness(true)

    await expect(
      relaunchLens(runtimeCtx(fresh), undefined, { lensId: 'correctness' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'lens_launch_context_missing' })
    await relaunchLens(
      runtimeCtx(fresh),
      undefined,
      {
        lensId: 'correctness',
        launch: {
          lenses: LENSES,
          round: 1,
          mode: 'full',
          rangeBase: 'a',
          rangeHead: 'b',
          depth: 'deep',
          criteria: 'C',
          member: ws.members[0]!,
          memberPath: fresh.apiDir
        }
      },
      ORCH_CALLER
    )

    expect(fresh.launchedWorkers).toHaveLength(1)
    expect(fresh.launchedWorkers[0]!.brief).toContain('Criteria (verbatim):\nC')
    fresh.cleanup()
  })
})

describe('checkpoint-owned rounds', () => {
  beforeEach(async () => {
    h.cleanup()
    h = createHarness()
    await seedRun(h, { kind: 'task-graph', checkpointIds: ['cp1', 'cp2'] })
  })

  function startCheckpointRound(checkpointId: string) {
    return startRound(h, {
      owner: 'checkpoint',
      checkpointId,
      depth: 'standard',
      persist: (state, record) => {
        state.taskGraph!.checkpoints.find((c) => c.id === checkpointId)!.round = record
      }
    })
  }

  it('stores the round on its checkpoint and tags ledger entries as checkpoint findings', async () => {
    await startCheckpointRound('cp1')
    const sessionId =
      h.getWorkstream().pipelineRun!.stages['graph']!.taskGraph!.checkpoints[0]!.round!.lenses[
        'correctness'
      ]!.sessionId!

    await recordLensReport(
      runtimeCtx(h),
      undefined,
      { report: makeReport('correctness', sessionId, [makeFinding('C1', 'correctness')]) },
      { agentSessionId: sessionId }
    )

    expect(h.getWorkstream().rulingsLedger).toMatchObject([
      { stageId: 'graph', origin: 'checkpoint' }
    ])
    expect(h.launchedWorkers[0]!.brief).toContain('depth: standard')
  })

  it('asks for a checkpointId when two checkpoint rounds could be meant', async () => {
    await startCheckpointRound('cp1')
    await startCheckpointRound('cp2')

    await expect(
      relaunchLens(runtimeCtx(h), undefined, { lensId: 'correctness' }, ORCH_CALLER)
    ).rejects.toMatchObject({ reason: 'checkpoint_ambiguous' })
  })
})
