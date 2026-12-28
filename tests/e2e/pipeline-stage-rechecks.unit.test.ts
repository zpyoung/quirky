import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { rechecksReportResult } from '../../plugins/pipelines/src/contracts/pipelines-rechecks-v1'
import {
  pipelineDefinitionSchema,
  validatePipelineDefinition
} from '../../plugins/pipelines/src/domain/pipeline-schema'
import type { PipelineEngine } from '../../plugins/pipelines/src/engine/pipeline-engine'
import { recheckPage } from '../../plugins/pipelines/src/replay/recheck-records'
import { recheckReport } from '../../plugins/pipelines/src/replay/recheck-report'
import { cleanState, project, ran } from './pipeline-gate-fixtures'
import { A, B, REMOTE, setup, WORKTREE, type Members } from './pipeline-proof-fixtures'

const C = 'c'.repeat(40)
type Stage = z.input<typeof pipelineDefinitionSchema>['stages'][number]
type Recheck = NonNullable<Stage['recheck']>

const requirements = {
  source: 'heimdall',
  id: 'week-goal',
  revision: 'r3',
  digest: '1'.repeat(64),
  snapshot: { id: 'snap-3', digest: '2'.repeat(64) },
  criteria: [
    { id: 'HEIM-REQ-1', stages: ['fix'] },
    { id: 'HEIM-REQ-2', stages: ['ship'] }
  ]
}

const TWO: Members = [
  ['service', 'git'],
  ['web', 'git']
]

/** Bug fix over a host whose test fails wherever `broken` says it does. */
function setupRechecks(
  members: Members = WORKTREE,
  recheck: Recheck | null = {},
  gates: Parameters<typeof setup>[1] = {}
) {
  const broken = new Set<string>()
  const f = setup([...members], gates)
  const run = f.runSnapshot.getMockImplementation()!
  const ranFor: string[] = []
  const hooks: { onCheck: () => Promise<void> } = { onCheck: async () => {} }
  f.runSnapshot.mockImplementation(async (request) => {
    const result = await run(request)
    if (request.baseRef || request.operationId.includes('_reproduce_')) {
      return result
    }
    const at = 'headBefore' in result ? result.headBefore : null
    ranFor.push(`${request.workspaceId.split(':')[1]}@${at?.[0]}`)
    await hooks.onCheck()
    return broken.has(at ?? '')
      ? { ...ran(1, 'FAIL week-goal.test.ts'), headBefore: at, headAfter: at }
      : result
  })
  const { definition, revision } = f.library.get(project, 'bug-fix')!
  f.library.saveDefinition(project, {
    definition: {
      ...definition!,
      stages: definition!.stages.map((stage) =>
        stage.id === 'fix' && recheck
          ? { ...stage, recheck: { max: 3, unavailable: 'ask' as const, ...recheck } }
          : stage
      )
    },
    expectedRevision: revision,
    actor: 'owner'
  })
  const start = async () => {
    const { runId } = await f.engine.apply(project, {
      scopeId: 'ws_1',
      pipelineId: 'bug-fix',
      startStageId: 'reproduce',
      operationId: 'apply',
      launchContext: { requirements }
    })
    await f.advance(runId, 'reproduce')
    expect((await f.advance(runId, 'fix')).outcome).toBe('passed')
    expect((await f.advance(runId, 'simplify')).outcome).toBe('passed')
    return runId
  }
  const reviewAt = async (runId: string, engine: PipelineEngine = f.engine) => {
    await f.review(runId)
    return f.advance(runId, 'review', engine)
  }
  const page = (runId: string) =>
    recheckPage(f.read(runId), f.runs.replay.ledger.records(project, runId), undefined).records
  const of = <K extends ReturnType<typeof page>[number]['record']>(runId: string, kind: K) =>
    page(runId).filter(
      (record): record is Extract<ReturnType<typeof page>[number], { record: K }> =>
        record.record === kind
    )
  return {
    ...f,
    broken,
    ranFor,
    start,
    reviewAt,
    of,
    hooks
  }
}

type Rechecks = ReturnType<typeof setupRechecks>

describe.each([
  ['a worktree', WORKTREE],
  ['a remote worktree', REMOTE]
] as const)('a repair after an accepted check, on %s', (_name, members) => {
  it('checks the new commit again and goes on without asking', async () => {
    const f = setupRechecks([...members])
    const runId = await f.start()
    const evidence = structuredClone(f.read(runId).stages.fix!.gateResults)
    const before = f.runSnapshot.mock.calls.length
    f.moveTo(B)

    expect((await f.reviewAt(runId)).outcome).toBe('passed')
    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('passed')
    expect(f.read(runId).status).toBe('completed')
    expect(f.cards(runId)).toEqual([])
    // the base was already seen to fail, so only the repaired commit ran.
    expect(f.runSnapshot.mock.calls.length - before).toBe(1)
    expect(f.runSnapshot.mock.lastCall?.[0].overlays).toEqual([
      { relativePath: 'src/week-goal.test.ts', content: 'expect(goal).toBeNull()' }
    ])
    const { gateResults, applicability } = f.read(runId).stages.fix!
    expect(gateResults.slice(0, evidence.length)).toEqual(evidence)
    expect(gateResults.at(-1)?.inputFingerprint).toBe(B)
    expect(applicability?.service).toMatchObject({ applicability: 'applies' })
    expect(f.of(runId, 'recheck')).toMatchObject([
      {
        stageId: 'fix',
        neededBy: { stageId: 'review', attempt: 1 },
        reasons: ['input_changed'],
        from: A,
        to: B,
        outcome: 'passed',
        runnerMs: 1,
        requirements: { revision: 'r3', criteria: ['HEIM-REQ-1'] }
      }
    ])
    f.db.close()
  })

  it('stops a repair that broke the accepted fix, and says which requirement it broke', async () => {
    const f = setupRechecks([...members])
    const runId = await f.start()
    f.moveTo(B)
    f.broken.add(B)

    const refused = await f.reviewAt(runId)
    expect(refused.outcome).toBe('failed')
    expect(refused.message).toContain(
      'Fix no longer passes on service at bbbbbbbb. This affects HEIM-REQ-1.'
    )
    expect(refused.message).toContain('FAIL week-goal.test.ts')
    expect(f.read(runId).currentStageId).toBe('review')
    expect(f.of(runId, 'requirement')).toMatchObject([
      { id: 'HEIM-REQ-1', snapshot: { id: 'snap-3', revision: 'r3' }, state: 'missing' },
      { id: 'HEIM-REQ-2', state: 'unverified', proofs: [] }
    ])

    // nothing changed, so the known failure stands and nothing runs.
    const runs = f.ranFor.length
    expect((await f.advance(runId, 'review')).outcome).toBe('failed')
    expect(f.ranFor).toHaveLength(runs)

    f.moveTo(C)
    expect((await f.reviewAt(runId)).outcome).toBe('passed')
    expect(f.of(runId, 'requirement')[0]).toMatchObject({ state: 'met' })
    expect(f.of(runId, 'finding').map(({ event, commit }) => [event, commit?.[0]])).toEqual([
      ['opened', 'a'],
      ['resolved', 'a'],
      ['reopened', 'b'],
      ['resolved', 'c']
    ])
    f.db.close()
  })
})

it('uses an earlier pass again once its commit is back, without running anything', async () => {
  const f = setupRechecks()
  const runId = await f.start()
  f.moveTo(B)
  f.broken.add(B)
  await f.reviewAt(runId)
  const runs = f.runSnapshot.mock.calls.length
  f.moveTo(A)

  expect((await f.advance(runId, 'review')).outcome).toBe('failed')
  expect(f.read(runId).currentStageId).toBe('review')
  // the review was of B, so A needs its own.
  expect((await f.reviewAt(runId)).outcome).toBe('passed')
  expect(f.runSnapshot).toHaveBeenCalledTimes(runs)
  expect(f.of(runId, 'recheck').map(({ outcome, to }) => [outcome, to?.[0]])).toEqual([
    ['failed', 'b'],
    ['reused', 'a']
  ])
  expect(f.of(runId, 'requirement')[0]).toMatchObject({
    state: 'met',
    proofs: [{ commit: A, applicability: 'applies' }]
  })
  f.db.close()
})

/** Feature from its first check on, with only that check able to run again. */
function setupFeature(members: Members) {
  const f = setup([...members])
  const { definition, revision } = f.library.get(project, 'feature')!
  const inOrder = ['implement', 'review', 'draft-pr'].map((id) =>
    definition!.stages.find((stage) => stage.id === id)!
  )
  f.library.saveDefinition(project, {
    definition: {
      ...definition!,
      stages: inOrder.map((stage) =>
        stage.id === 'implement'
          ? { ...stage, inputs: [], required: true, recheck: { max: 3, unavailable: 'ask' } }
          : stage
      )
    },
    expectedRevision: revision,
    actor: 'owner'
  })
  return f
}

it('keeps the proof of an unaffected workspace when the workstream gains one mid-check', async () => {
  const f = setupFeature(TWO)
  const runId = await f.apply('feature', 'implement')
  await f.advance(runId, 'implement')
  const proof = structuredClone(f.read(runId).stages.implement!.gateResults)
  f.moveTo(B, 'service')
  await f.review(runId)
  f.runSnapshot.mockClear()

  const check = f.runSnapshot.getMockImplementation()!
  f.runSnapshot.mockImplementationOnce(async (request) => {
    const get = f.scope.get.bind(f.scope)
    f.scope.get = async (...args) => {
      const fetched = await get(...args)
      return fetched.found
        ? { ...fetched, snapshot: { ...fetched.snapshot, membershipRevision: 2 } }
        : fetched
    }
    return check(request)
  })
  expect((await f.advance(runId, 'review')).outcome).toBe('stale-discarded')
  const late = f.read(runId).stages.implement!
  expect(late.gateResults).toEqual(proof)
  expect(late.rechecks).toMatchObject([{ memberKey: 'service', outcome: 'discarded' }])

  expect((await f.advance(runId, 'review')).outcome).toBe('passed')
  expect(f.runSnapshot.mock.calls.map(([request]) => request.workspaceId)).toEqual([
    'worktree:service',
    'worktree:service'
  ])
  expect(f.startWorker).not.toHaveBeenCalled()
  expect(f.read(runId).stages.implement!.applicability).toMatchObject({
    service: { applicability: 'applies' },
    web: { applicability: 'applies' }
  })
  f.db.close()
})

it('calls a requirement partly met while one workspace fails its check', async () => {
  const f = setupFeature(TWO)
  const { runId } = await f.engine.apply(project, {
    scopeId: 'ws_1',
    pipelineId: 'feature',
    startStageId: 'implement',
    operationId: 'apply',
    launchContext: {
      requirements: { ...requirements, criteria: [{ id: 'HEIM-REQ-1', stages: ['implement'] }] }
    }
  })
  await f.advance(runId, 'implement')
  f.moveTo(B, 'service')
  await f.review(runId)
  f.runSnapshot.mockResolvedValueOnce({ ...ran(1, 'FAIL'), headBefore: B, headAfter: B })

  expect((await f.advance(runId, 'review')).outcome).toBe('failed')
  expect(
    recheckPage(f.read(runId), [], undefined).records.find(({ record }) => record === 'requirement')
  ).toMatchObject({
    state: 'partial',
    proofs: [
      { member: { key: 'service' }, result: 'failed', commit: B },
      { member: { key: 'web' }, result: 'passed', commit: A }
    ]
  })

  // once it has left the workstream, its failure is history and the rest decides.
  f.ws.removeMember('ws_1', 'service')
  await f.review(runId)
  expect((await f.advance(runId, 'review')).outcome).toBe('passed')
  const { records } = recheckPage(f.read(runId), [], undefined)
  expect(records.find(({ record }) => record === 'requirement')).toMatchObject({
    state: 'met',
    proofs: [{ member: { key: 'web' }, result: 'passed', commit: A }]
  })
  expect(records.filter(({ record }) => record === 'finding')).toMatchObject([
    { event: 'opened', member: { key: 'service' }, commit: B }
  ])
  f.db.close()
})

/** The feature with one requirement, which only its first check covers. */
async function implementedFor(members: Members) {
  const f = setupFeature(members)
  const { runId } = await f.engine.apply(project, {
    scopeId: 'ws_1',
    pipelineId: 'feature',
    startStageId: 'implement',
    operationId: 'apply',
    launchContext: {
      requirements: { ...requirements, criteria: [{ id: 'HEIM-REQ-1', stages: ['implement'] }] }
    }
  })
  await f.advance(runId, 'implement')
  return {
    ...f,
    runId,
    failAtB: async (memberKey: string) => {
      f.moveTo(B, memberKey)
      await f.review(runId)
      f.runSnapshot.mockResolvedValueOnce({ ...ran(1, 'FAIL'), headBefore: B, headAfter: B })
    },
    requirement: () =>
      recheckPage(f.read(runId), [], undefined).records.find(
        ({ record }) => record === 'requirement'
      )
  }
}

it('no longer names a workspace that has left when the owner is asked about the review', async () => {
  const f = await implementedFor(TWO)
  await f.failAtB('web')
  await f.advance(f.runId, 'review')
  f.ws.removeMember('ws_1', 'web')
  for (const reviewer of ['one', 'two']) {
    await f.engine.recordReviewerVerdict(project, {
      runId: f.runId,
      stageId: 'review',
      bySessionId: `tool:${reviewer}`,
      status: 'fail',
      findingKeys: ['goal-is-wrong'],
      summary: 'The goal is wrong.'
    })
  }

  expect(f.cards(f.runId)).toMatchObject([{ kind: 'round-cap' }])
  expect(f.cards(f.runId)[0]).not.toHaveProperty('covers')
  expect(f.lastBody()).not.toContain('no longer passes')
  f.db.close()
})

it('leaves a requirement unverified while a workspace that joined later was never checked', async () => {
  const f = await implementedFor(WORKTREE)
  const get = f.scope.get.bind(f.scope)
  f.scope.get = async (...args) => {
    const fetched = await get(...args)
    const [service] = fetched.found ? fetched.snapshot.members : []
    return fetched.found && service
      ? {
          ...fetched,
          snapshot: {
            ...fetched.snapshot,
            members: [service, { ...service, memberKey: 'web', workspaceId: 'worktree:web' }]
          }
        }
      : fetched
  }
  f.dirty.add('web')
  await f.review(f.runId)
  await f.advance(f.runId, 'review')

  expect(f.read(f.runId).stages.implement!.applicability?.web?.reasons).toEqual(['missing_record'])
  expect(f.requirement()).toMatchObject({ state: 'unverified', proofs: [{ result: 'passed' }] })
  f.db.close()
})

it('never counts an earlier pass for a repeat that failed before it was judged', async () => {
  const f = await implementedFor(WORKTREE)
  await f.failAtB('service')
  const { getRun } = f.runs
  f.runs.getRun = (...args) => {
    const run = getRun.apply(f.runs, args)
    if (run?.stages.implement!.rechecks?.at(-1)?.outcome === 'failed') {
      throw new Error('stopped before judging')
    }
    return run
  }
  await expect(f.advance(f.runId, 'review')).rejects.toThrow('stopped before judging')
  f.runs.getRun = getRun

  expect(f.requirement()).toMatchObject({
    state: 'missing',
    proofs: [{ result: 'failed', applicability: null, commit: B }]
  })
  expect(f.completion(f.runId, 'implement')).toEqual({ kind: 'fails-now' })
  f.db.close()
})

it('names the broken check when the owner is asked to accept the review as it is', async () => {
  const f = setupRechecks()
  const runId = await f.start()
  f.moveTo(B)
  f.broken.add(B)
  await f.reviewAt(runId)
  for (const reviewer of ['one', 'two']) {
    await f.engine.recordReviewerVerdict(project, {
      runId,
      stageId: 'review',
      bySessionId: `tool:${reviewer}`,
      status: 'fail',
      findingKeys: ['goal-is-wrong'],
      summary: 'The goal is wrong.'
    })
  }

  expect(f.cards(runId)).toMatchObject([{ kind: 'round-cap', covers: ['fix'] }])
  expect(f.lastBody()).toContain(
    'Fix no longer passes on service at bbbbbbbb. This affects HEIM-REQ-1.'
  )
  await f.answer(runId, 'review', 'accept')
  expect(f.read(runId).currentStageId).toBe('draft-pr')
  expect(f.of(runId, 'requirement')[0]).toMatchObject({ state: 'missing' })
  f.db.close()
})

describe.each([
  ['optional', false],
  ['required', true]
])('the round cap of a last review that is %s', (_name, required) => {
  /** Two reviewers in a row repeat one finding, so the card about the review is filed. */
  const capReview = async (
    unavailable: 'ask' | 'fail',
    spoil: (f: Rechecks, runId: string) => Promise<void>
  ) => {
    const f = setupRechecks(WORKTREE, { unavailable })
    const { definition, revision } = f.library.get(project, 'bug-fix')!
    f.library.saveDefinition(project, {
      definition: {
        ...definition!,
        stages: definition!.stages
          .filter(({ id }) => id !== 'draft-pr')
          .map((stage) => (stage.id === 'review' ? { ...stage, required } : stage))
      },
      expectedRevision: revision,
      actor: 'owner'
    })
    const runId = await f.start()
    f.moveTo(B)
    await spoil(f, runId)
    for (const reviewer of ['one', 'two']) {
      await f.engine.recordReviewerVerdict(project, {
        runId,
        stageId: 'review',
        bySessionId: `tool:${reviewer}`,
        status: 'fail',
        findingKeys: ['goal-is-wrong'],
        summary: 'The goal is wrong.'
      })
    }
    return { f, runId }
  }

  const failsUnderUncommittedFile = async (f: Rechecks, runId: string) => {
    f.broken.add(B)
    expect((await f.reviewAt(runId)).outcome).toBe('failed')
    f.dirty.add('service')
  }
  const timesOut = async (f: Rechecks, runId: string) => {
    f.runSnapshot.mockResolvedValueOnce({
      ...ran(null),
      timedOut: true,
      headBefore: B,
      headAfter: B
    })
    if ((await f.reviewAt(runId)).outcome === 'needs-approval') {
      await f.answer(runId, 'review', 'send-back')
    }
  }
  const FAILS = 'Fix no longer passes on service at bbbbbbbb. This affects HEIM-REQ-1.'
  const UNKNOWN =
    "Quirky can't confirm that Fix still passes on service at bbbbbbbb. This affects HEIM-REQ-1."

  it.each([
    ['fails under an uncommitted file', 'ask', failsUnderUncommittedFile, FAILS],
    ['fails under an uncommitted file', 'fail', failsUnderUncommittedFile, FAILS],
    ['timed out', 'ask', timesOut, UNKNOWN],
    ['timed out', 'fail', timesOut, UNKNOWN]
  ] as const)(
    "names the required fix, and is the owner's, when its repeat %s (%s)",
    async (_why, policy, spoil, text) => {
      const { f, runId } = await capReview(policy, spoil)
      expect(f.cards(runId).at(-1)).toMatchObject({ kind: 'round-cap', covers: ['fix'] })
      expect(f.asked.mock.lastCall?.[1].floor).toBe('required-stage')
      expect(f.lastBody().split(text)).toHaveLength(2)

      await f.answer(runId, 'review', 'accept', 'liaison')
      expect(f.read(runId)).toMatchObject({ status: 'running', currentStageId: 'review' })
      f.db.close()
    }
  )

  it.each([
    ['fails under an uncommitted file', failsUnderUncommittedFile],
    ['timed out', timesOut]
  ])('completes the run once the owner accepts a repeat that %s', async (_why, spoil) => {
    const { f, runId } = await capReview('ask', spoil)
    await f.answer(runId, 'review', 'accept')
    expect(f.read(runId).status).toBe('completed')
    f.db.close()
  })

  it('names the known failure when the workstream lists no workspace any more', async () => {
    const { f, runId } = await capReview('ask', async (rechecks, id) => {
      await failsUnderUncommittedFile(rechecks, id)
      const { get } = rechecks.scope
      rechecks.scope.get = async (...args) => {
        const fetched = await get(...args)
        return fetched.found
          ? { ...fetched, snapshot: { ...fetched.snapshot, members: [] } }
          : fetched
      }
    })
    expect(f.cards(runId).at(-1)).toMatchObject({ kind: 'round-cap', covers: ['fix'] })
    expect(f.lastBody()).toContain(FAILS)
    f.db.close()
  })
})

describe('skipping an optional delivery', () => {
  const giveUpAt = async (unavailable: 'ask' | 'fail', spoil: (f: Rechecks) => void) => {
    const f = setupRechecks(WORKTREE, { unavailable })
    const { definition, revision } = f.library.get(project, 'bug-fix')!
    f.library.saveDefinition(project, {
      definition: {
        ...definition!,
        stages: definition!.stages.filter(({ id }) => id !== 'review')
      },
      expectedRevision: revision,
      actor: 'owner'
    })
    const runId = await f.start()
    spoil(f)
    for (const _ of [1, 2, 3]) {
      expect((await f.advance(runId, 'draft-pr')).outcome).toBe('failed')
    }
    expect(f.cards(runId)).toMatchObject([{ kind: 'attempts-exhausted', covers: ['fix'] }])
    expect(f.asked.mock.lastCall?.[1].floor).toBe('required-stage')
    return { f, runId }
  }

  it.each([
    [
      'fails its check',
      'ask',
      (f: Rechecks) => {
        f.moveTo(B)
        f.broken.add(B)
      }
    ],
    ['cannot be confirmed', 'fail', (f: Rechecks) => f.dirty.add('service')]
  ] as const)("is the owner's call while the required fix %s", async (_why, policy, spoil) => {
    const { f, runId } = await giveUpAt(policy, spoil)
    await f.answer(runId, 'draft-pr', 'skip', 'liaison')
    expect(f.read(runId)).toMatchObject({ status: 'running', currentStageId: 'draft-pr' })
    f.db.close()
  })

  it('completes the run once the owner chooses it', async () => {
    const { f, runId } = await giveUpAt('fail', (rechecks) => rechecks.dirty.add('service'))
    await f.answer(runId, 'draft-pr', 'skip')
    expect(f.read(runId)).toMatchObject({ status: 'completed' })
    f.db.close()
  })
})

describe('a result that comes back after things moved on', () => {
  it('never carries over to the commit that replaced the one it checked', async () => {
    const f = setupRechecks()
    const runId = await f.start()
    f.moveTo(B)
    f.hooks.onCheck = async () => f.moveTo(A)

    expect((await f.reviewAt(runId)).outcome).toBe('check-error')
    expect(f.read(runId).currentStageId).toBe('review')
    expect(f.of(runId, 'recheck')).toMatchObject([{ to: B, outcome: 'discarded' }])
    f.db.close()
  })

  it('is noted and dropped when the run was stopped meanwhile', async () => {
    const f = setupRechecks()
    const runId = await f.start()
    const results = f.read(runId).stages.fix!.gateResults.length
    f.moveTo(B)
    f.hooks.onCheck = async () => {
      await f.engine.stopRun(project, runId, 'stopped')
    }

    expect((await f.reviewAt(runId)).outcome).toBe('stale-discarded')
    expect(f.read(runId)).toMatchObject({ status: 'stopped' })
    expect(f.read(runId).stages.fix!.gateResults).toHaveLength(results)
    expect(f.of(runId, 'recheck')).toMatchObject([{ outcome: 'discarded', checkKey: null }])
    f.db.close()
  })

  const restartMidCheck = async () => {
    const f = setupRechecks()
    const runId = await f.start()
    f.moveTo(B)
    let saved = f.read(runId)
    f.hooks.onCheck = async () => {
      saved = f.read(runId)
    }
    await f.reviewAt(runId)
    f.runs.commitRun(saved)
    expect(f.of(runId, 'recheck')).toMatchObject([{ outcome: 'running', finishedAt: null }])
    return { f, runId }
  }

  it('never shows a check as running once a restarted run was stopped', async () => {
    const { f, runId } = await restartMidCheck()
    await f.engine.stopRun(project, runId, 'stopped')

    expect(f.of(runId, 'recheck')).toMatchObject([{ outcome: 'interrupted' }])
    expect(recheckReport(f.runs, project).strategies).toMatchObject([
      { rechecks: { interrupted: 1 } }
    ])
    f.db.close()
  })

  it('counts a check that a restart cut short, and runs it again', async () => {
    const { f, runId } = await restartMidCheck()

    expect((await f.advance(runId, 'review')).outcome).toBe('passed')
    expect(f.of(runId, 'recheck').map(({ outcome }) => outcome)).toEqual(['interrupted', 'passed'])
    f.db.close()
  })
})

it('says that a repeat could not confirm the fix when none are left, not that the work changed', async () => {
  const f = setupRechecks(WORKTREE, { max: 1 })
  const runId = await f.start()
  f.moveTo(B)
  f.runSnapshot.mockResolvedValueOnce({
    ...ran(null),
    timedOut: true,
    headBefore: B,
    headAfter: B
  })
  expect((await f.reviewAt(runId)).outcome).toBe('needs-approval')
  await f.answer(runId, 'review', 'send-back')

  expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
  expect(f.lastBody()).toContain(
    "Quirky can't confirm that Fix still passes on service at bbbbbbbb. This affects HEIM-REQ-1. Its check has already run again 1 time."
  )
  expect(f.lastBody()).not.toContain('keeps changing')
  f.db.close()
})

it('keeps an approval of the same commit when a file is left uncommitted after it was asked for', async () => {
  const f = setupRechecks()
  const { definition, revision } = f.library.get(project, 'bug-fix')!
  f.library.saveDefinition(project, {
    definition: {
      ...definition!,
      stages: definition!.stages.map((stage) =>
        stage.id === 'review' ? { ...stage, handoffApproval: true } : stage
      )
    },
    expectedRevision: revision,
    actor: 'owner'
  })
  const runId = await f.start()
  expect((await f.reviewAt(runId)).outcome).toBe('needs-approval')
  f.dirty.add('service')
  await f.answer(runId, 'review', 'approve')
  expect(f.read(runId).currentStageId).toBe('draft-pr')
  f.db.close()
})

describe('when the work keeps changing', () => {
  const useUp = async () => {
    const f = setupRechecks(WORKTREE, { max: 1 })
    const runId = await f.start()
    f.moveTo(B)
    f.broken.add(B)
    await f.reviewAt(runId)
    f.moveTo(C)
    const runs = f.ranFor.length
    expect((await f.reviewAt(runId)).outcome).toBe('needs-approval')
    expect(f.ranFor).toHaveLength(runs)
    expect(f.cards(runId)).toMatchObject([{ kind: 'rechecks-exhausted', state: 'pending' }])
    expect(f.lastBody()).toContain(
      'Fix failed at bbbbbbbb, but service is now at cccccccc. Its check has already run again 1 time'
    )
    return { f, runId }
  }

  it('runs one more check only when the owner allows it', async () => {
    const { f, runId } = await useUp()
    await f.answer(runId, 'review', 'retry')

    expect((await f.advance(runId, 'review')).outcome).toBe('passed')
    expect(f.of(runId, 'recheck').at(-1)).toMatchObject({ to: C, outcome: 'passed' })
    f.db.close()
  })

  it('says that the check still fails when only the repeats of a known failure are used up', async () => {
    const f = setupRechecks(WORKTREE, { max: 1 })
    const runId = await f.start()
    f.moveTo(B)
    f.broken.add(B)
    await f.reviewAt(runId)
    await f.advance(runId, 'review')
    await f.advance(runId, 'review')
    await f.answer(runId, 'review', 'keep-trying')

    expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain(
      'Fix no longer passes on service at bbbbbbbb. This affects HEIM-REQ-1. Its check has already run again 1 time.'
    )
    expect(f.lastBody()).not.toContain('keeps changing')
    f.db.close()
  })

  it('never calls the requirement met when the owner accepts it unchecked', async () => {
    const { f, runId } = await useUp()
    await f.answer(runId, 'review', 'approve')

    expect(f.read(runId).currentStageId).toBe('draft-pr')
    expect(f.of(runId, 'requirement')[0]).toMatchObject({ state: 'unverified' })
    f.db.close()
  })
})

describe('work whose commit cannot be confirmed', () => {
  const deliverDirty = async (unavailable: 'ask' | 'fail') => {
    const f = setupRechecks(WORKTREE, { unavailable })
    const runId = await f.start()
    await f.reviewAt(runId)
    const runs = f.ranFor.length
    f.dirty.add('service')
    const delivered = await f.advance(runId, 'draft-pr')
    expect(f.ranFor).toHaveLength(runs)
    return { f, runId, delivered }
  }

  it('asks the owner once, and then delivers what they accepted', async () => {
    const { f, runId, delivered } = await deliverDirty('ask')
    expect(delivered.outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain(
      "Quirky can't confirm that Fix still passes on service, because it has uncommitted changes. This affects HEIM-REQ-1."
    )
    await f.answer(runId, 'draft-pr', 'approve')

    expect(f.read(runId).status).toBe('completed')
    expect(f.of(runId, 'requirement')[0]).toMatchObject({ state: 'unverified' })
    f.db.close()
  })

  it('never says that a check which passed could not run', async () => {
    let head = A
    let isUnreadable = false
    const f = setupRechecks(
      WORKTREE,
      { max: 1 },
      {
        readWorkspaceState: async () => {
          if (!isUnreadable) {
            return cleanState(head)
          }
          isUnreadable = false
          return { state: 'unavailable', reason: 'git_unreadable' }
        }
      }
    )
    const runId = await f.start()
    head = B
    f.moveTo(B)
    f.hooks.onCheck = async () => {
      isUnreadable = true
    }

    expect((await f.reviewAt(runId)).outcome).toBe('needs-approval')
    expect(f.lastBody()).toContain(
      "Quirky can't confirm that Fix still passes on service, because its check passed, but the commit it ran on could not be confirmed."
    )
    expect(f.of(runId, 'recheck')).toMatchObject([{ to: B, outcome: 'unavailable' }])
    expect(f.of(runId, 'requirement')[0]).toMatchObject({ state: 'unverified' })
    f.db.close()
  })

  it('leaves a folder to the owner once, since no check can run on it', async () => {
    const f = setupFeature([['service', 'folder']])
    const runId = await f.apply('feature', 'implement')
    expect((await f.advance(runId, 'implement')).outcome).toBe('needs-approval')
    await f.answer(runId, 'implement', 'approve')
    await f.review(runId)

    expect((await f.advance(runId, 'review')).outcome).toBe('needs-approval')
    expect(f.lastBody()).not.toContain('Implement')
    await f.answer(runId, 'review', 'approve')
    expect(f.read(runId).currentStageId).toBe('draft-pr')
    expect(f.read(runId).stages.implement!.rechecks).toBeUndefined()
    expect(f.cards(runId)).toHaveLength(2)
    f.db.close()
  })

  it('fails the stage when the policy says so, and passes it once the work is committed', async () => {
    const { f, runId, delivered } = await deliverDirty('fail')
    expect(delivered.outcome).toBe('failed')
    expect(f.cards(runId)).toEqual([])
    f.dirty.clear()

    expect((await f.advance(runId, 'draft-pr')).outcome).toBe('passed')
    f.db.close()
  })
})

it('refuses the policy where no check could be repeated or no later stage depends on it', () => {
  const stage = (changes: Partial<Stage>): Stage => ({
    id: 'fix',
    name: 'Fix',
    prompt: 'Fix it.',
    required: true,
    gate: { kind: 'evidence', check: 'tests-pass' },
    recheck: {},
    ...changes
  })
  const codes = (changes: Partial<Stage>) =>
    validatePipelineDefinition(
      pipelineDefinitionSchema.parse({ id: 'fix', name: 'Fix', stages: [stage(changes)] })
    ).map(({ code }) => code)

  expect(codes({})).toEqual([])
  expect(codes({ gate: { kind: 'reviewer' } })).toContain('recheck_without_check')
  expect(codes({ gate: { kind: 'evidence', check: 'draft-pr-open' } })).toContain(
    'recheck_without_check'
  )
  expect(codes({ required: false })).toContain('recheck_not_required')
})

it('reports what runs with the policy caught beside what the others left to the owner', async () => {
  const report = async (recheck: Recheck | null) => {
    const f = setupRechecks(WORKTREE, recheck)
    const runId = await f.start()
    f.moveTo(B)
    f.broken.add(B)
    await f.reviewAt(runId)
    if (!recheck) {
      await f.answer(runId, 'review', 'approve')
    }
    const result = rechecksReportResult.parse(recheckReport(f.runs, project))
    f.db.close()
    return result
  }

  const off = await report(null)
  expect(off.policy.off).toEqual({
    runs: 1,
    ownerQuestions: 1,
    acceptedUnchecked: 1,
    regressionsFound: 0
  })
  expect(off.strategies).toEqual([])

  const on = await report({})
  expect(on.policy.on).toEqual({
    runs: 1,
    ownerQuestions: 0,
    acceptedUnchecked: 0,
    regressionsFound: 1
  })
  expect(on.strategies).toMatchObject([
    {
      strategy: 'untracked',
      checks: { count: 1, failed: 1, runnerMs: 1, untimed: 0 },
      rechecks: { failed: 1 },
      reviews: { count: 0, cost: { quality: 'unavailable' } }
    }
  ])
})
