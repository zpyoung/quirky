import type { ResourceSourceView } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pipelineDefinitionSchema } from '../../plugins/pipelines/src/domain/pipeline-schema'
import { readLiveRunRecords } from '../../plugins/pipelines/src/history/live-run-records'
import { deriveRunDelivery } from '../../plugins/pipelines/src/history/run-delivery'
import { liveVerificationSchema } from '../../plugins/pipelines/src/history/run-delivery-sources'
import { project, ran } from './pipeline-gate-fixtures'
import { A, B, setup, WORKTREE, type Members } from './pipeline-proof-fixtures'

const TWO: Members = [
  ['service', 'git'],
  ['web', 'git']
]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-01-01T00:00:00Z') })
})

afterEach(() => {
  vi.useRealTimers()
})

const later = () => vi.setSystemTime(Date.now() + 1000)

/** What the host derives for the run, from the records Pipelines provides now. */
function deliveryOf({ db, runs }: ReturnType<typeof setup>, runId: string) {
  const source = (type: 'run-status' | 'run-cost' | 'run-verification'): ResourceSourceView => {
    const read = readLiveRunRecords(db, runs.history, project, type, runId)!
    return {
      state: 'current',
      schema: 1,
      revision: read.revision,
      freshness: { observedAt: 1, staleAt: null },
      coverage: { state: 'complete', missing: [] },
      records: read.records
    }
  }
  const { records } = deriveRunDelivery({
    type: 'run-delivery',
    key: runId,
    schema: 1,
    sources: {
      run: source('run-status'),
      cost: source('run-cost'),
      verification: source('run-verification')
    }
  })
  return records.map(({ value }) => value)
}

/** An agent starts to change one workspace for this stage. */
function startWork(
  { read, runs }: ReturnType<typeof setup>,
  runId: string,
  stageId: string,
  memberKey: string
): void {
  const run = read(runId)
  run.stages[stageId]!.sessions.push({
    sessionId: `session:${memberKey}`,
    role: 'work',
    memberKey,
    hostId: 'local',
    surface: 'chat',
    agent: 'claude',
    model: null,
    family: null,
    castReason: 'primary',
    round: null,
    attempt: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: new Date().toISOString(),
    endedAt: null,
    outcome: 'running'
  })
  runs.commitRun(run, run.revision)
  later()
}

type Gate = 'review' | 'approval' | 'handoff'

/** A run whose implement stage passed at A and is checked again when the last stage finds it changed. */
async function implementedAtA(members: Members = WORKTREE, last: Gate = 'review') {
  const f = setup([...members])
  const { definition, revision } = f.library.get(project, 'feature')!
  const recheck = { max: 3, unavailable: 'ask' as const }
  f.library.saveDefinition(project, {
    definition: {
      ...definition!,
      stages: definition!.stages.flatMap((stage) =>
        stage.id === 'implement'
          ? [{ ...stage, inputs: [], required: true, recheck }]
          : stage.id === 'review'
            ? [
                {
                  ...stage,
                  ...(last === 'approval' ? { gate: { kind: 'approval' as const } } : {}),
                  ...(last === 'handoff' ? { handoffApproval: true } : {})
                }
              ]
            : []
      )
    },
    expectedRevision: revision,
    actor: 'owner'
  })
  const runId = await f.apply('feature', 'implement')
  await f.advance(runId, 'implement')
  later()
  return {
    ...f,
    moveTo: (oid: string, key?: string) => {
      f.moveTo(oid, key)
      later()
    },
    review: () => f.review(runId),
    answerReview: async (optionId: string) => {
      later()
      await f.answer(runId, 'review', optionId)
    },
    startReviewSession: (memberKey = 'service') => startWork(f, runId, 'review', memberKey),
    advanceReview: async () => {
      later()
      return (await f.advance(runId, 'review')).outcome
    },
    breakNextCheck: () =>
      f.runSnapshot.mockImplementationOnce(async () => {
        later()
        return { ...ran(1, 'FAIL'), headBefore: B, headAfter: B }
      }),
    completion: () => f.completion(runId, 'implement'),
    delivery: () => deliveryOf(f, runId),
    implementChecks: () => {
      const stage = readLiveRunRecords(
        f.db,
        f.runs.history,
        project,
        'run-verification',
        runId
      )!.records.find(({ id }) => id === 'stage.0')
      return liveVerificationSchema
        .parse(stage?.value)
        .checks.map(({ outcome, digest }) => [outcome, digest])
    }
  }
}

it.each([
  ['the only workspace', WORKTREE, 1],
  ['one of two workspaces', TWO, 2]
] as const)(
  'calls work verified after a repeated check passes in %s',
  async (_name, members, n) => {
    const f = await implementedAtA([...members])
    f.moveTo(B, 'service')
    await f.review()
    expect(await f.advanceReview()).toBe('passed')
    expect(f.completion()).toEqual({ kind: 'verified' })
    expect(f.delivery()).toContainEqual(
      expect.objectContaining({
        stageId: 'implement',
        verification: expect.objectContaining({
          state: 'verified',
          checks: Array.from({ length: n }, () => expect.objectContaining({ state: 'verified' }))
        })
      })
    )
    expect(f.delivery()).toContainEqual(expect.objectContaining({ delivery: 'verified' }))
  }
)

it('counts the earlier pass again once the work is back where it passed', async () => {
  const f = await implementedAtA()
  f.moveTo(B)
  await f.review()
  f.breakNextCheck()
  expect(await f.advanceReview()).not.toBe('passed')
  f.moveTo(A)
  await f.advanceReview()
  await f.review()
  expect(await f.advanceReview()).toBe('passed')
  expect(f.delivery()).toContainEqual(expect.objectContaining({ delivery: 'verified' }))
})

it('keeps showing a workspace that fails after the next one passes', async () => {
  const f = await implementedAtA(TWO)
  f.moveTo(B, 'service')
  f.moveTo(B, 'web')
  await f.review()
  f.breakNextCheck()
  expect(await f.advanceReview()).not.toBe('passed')
  expect(f.delivery()).toContainEqual(
    expect.objectContaining({
      stageId: 'implement',
      verification: expect.objectContaining({
        state: 'failed',
        checks: expect.arrayContaining([expect.objectContaining({ state: 'failed' })])
      })
    })
  )
})

it('counts a repeated check after the work of a stage that has none', async () => {
  const f = await implementedAtA(WORKTREE, 'approval')
  f.startReviewSession()
  f.moveTo(B)
  await f.advanceReview()
  await f.answerReview('approve')
  expect(f.implementChecks()).toEqual([['verified', B]])
  expect(f.delivery()).toContainEqual(expect.objectContaining({ delivery: 'verified' }))
})

it('follows the work each time it returns to a checked commit', async () => {
  const f = await implementedAtA(WORKTREE, 'handoff')
  for (const [oid, answer] of [
    [B, 'send-back'],
    [A, 'send-back'],
    [B, 'approve']
  ] as const) {
    f.moveTo(oid)
    await f.review()
    await f.advanceReview()
    expect(f.implementChecks()).toEqual([['verified', oid]])
    await f.answerReview(answer)
  }
  expect(f.delivery()).toContainEqual(expect.objectContaining({ delivery: 'verified' }))
})

it('leaves out a workspace that failed and then left the workstream', async () => {
  const f = await implementedAtA(TWO)
  f.moveTo(B, 'web')
  await f.review()
  f.breakNextCheck()
  expect(await f.advanceReview()).not.toBe('passed')
  // the workspace that never changed keeps its own result.
  expect(f.implementChecks()).toEqual([
    ['verified', A],
    ['failed', B]
  ])
  f.ws.removeMember('ws_1', 'web')
  await f.review()
  expect(await f.advanceReview()).toBe('passed')
  expect(f.implementChecks()).toEqual([['verified', A]])
  expect(f.delivery()).toContainEqual(expect.objectContaining({ delivery: 'verified' }))
})

it('ignores later work in a workspace that then left the workstream', async () => {
  const f = await implementedAtA(TWO, 'approval')
  f.startReviewSession('web')
  f.moveTo(B, 'web')
  f.ws.removeMember('ws_1', 'web')
  await f.advanceReview()
  await f.answerReview('approve')
  expect(f.implementChecks()).toEqual([['verified', A]])
  expect(f.delivery()).toContainEqual(expect.objectContaining({ delivery: 'verified' }))
})

it('never lets a repeat on one workspace vouch for later work in another', async () => {
  const f = setup([...TWO])
  f.library.create(project, {
    id: 'two-parts',
    name: 'Two parts',
    starter: 'blank',
    actor: 'owner'
  })
  const stage = (id: string, gate: object, more: object = {}) => ({
    id,
    name: id,
    prompt: id,
    required: true,
    gate,
    ...more
  })
  f.library.saveDefinition(project, {
    definition: pipelineDefinitionSchema.parse({
      id: 'two-parts',
      name: 'Two parts',
      stages: [
        stage('reproduce', { kind: 'evidence', check: 'test-fails-now' }),
        // its locked test is only in service.
        stage('fix', { kind: 'evidence', check: 'fails-at-base-passes-now' }, { recheck: {} }),
        stage(
          'suite',
          { kind: 'evidence', check: 'tests-pass', command: 'pnpm test' },
          { required: false }
        ),
        stage('polish', { kind: 'approval' }, { required: false })
      ]
    }),
    expectedRevision: 1,
    actor: 'owner'
  })
  const runId = await f.apply('two-parts', 'reproduce')
  for (const id of ['reproduce', 'fix', 'suite']) {
    expect((await f.advance(runId, id)).outcome).toBe('passed')
    later()
  }
  startWork(f, runId, 'polish', 'web')
  f.moveTo(B, 'web')
  await f.advance(runId, 'polish')
  later()
  await f.answer(runId, 'polish', 'approve')

  expect(f.read(runId).stages.fix!.applicability).toMatchObject({
    service: { applicability: 'applies' }
  })
  expect(deliveryOf(f, runId)).toContainEqual(
    expect.objectContaining({ status: 'completed', delivery: 'unverified' })
  )
  f.db.close()
})
