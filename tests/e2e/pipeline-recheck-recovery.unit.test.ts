import type { RecoveryAction, RecoveryState } from '@quirky/plugin-sdk/recovery-state'
import { afterEach, expect, it } from 'vitest'
import { BackgroundTickClock } from '../../plugins/pipelines/src/engine/background-tick-clock'
import { recoverRun } from '../../plugins/pipelines/src/engine/run-recovery-actions'
import { RunRecoveryGuard } from '../../plugins/pipelines/src/engine/run-recovery-guard'
import { describeRunRecovery } from '../../plugins/pipelines/src/engine/run-recovery-state'
import { readStageWaitStatus } from '../../plugins/pipelines/src/engine/stage-wait-status'
import { project, ran } from './pipeline-gate-fixtures'
import { A, B, setup } from './pipeline-proof-fixtures'

const C = 'c'.repeat(40)
const opened: { close: () => void }[] = []

afterEach(() => {
  for (const db of opened.splice(0)) {
    db.close()
  }
})

/** A bug fix accepted on commit A, whose repair on commit B makes Fix's check due again. */
async function repaired(max: number, isBroken: boolean) {
  const f = setup()
  opened.push(f.db)
  const clock = new BackgroundTickClock(0)
  const guard = new RunRecoveryGuard()
  const { definition, revision } = f.library.get(project, 'bug-fix')!
  f.library.saveDefinition(project, {
    definition: {
      ...definition!,
      stages: definition!.stages.map((stage) =>
        stage.id === 'fix' ? { ...stage, recheck: { max, unavailable: 'ask' } } : stage
      )
    },
    expectedRevision: revision,
    actor: 'owner'
  })
  const runId = await f.fixedOnA()

  const hooks = { onRecheck: async () => {} }
  const snapshot = f.runSnapshot.getMockImplementation()!
  f.runSnapshot.mockImplementation(async (request) => {
    const result = await snapshot(request)
    await hooks.onRecheck()
    return isBroken && 'headBefore' in result
      ? { ...ran(1, 'FAIL'), headBefore: result.headBefore, headAfter: result.headAfter }
      : result
  })
  const state = async (): Promise<RecoveryState> =>
    describeRunRecovery(f.runs, f.read(runId), {
      caller: 'desktop',
      wait: await readStageWaitStatus(f.scope, f.read(runId)),
      clock,
      nowMs: Date.now()
    })
  const act = async (action: Exclude<RecoveryAction, 'inspect'>) => {
    const item = (await state()).items[0]!
    return recoverRun(
      { runs: f.runs, engine: f.engine, scope: f.scope, clock, guard, caller: 'desktop' },
      project,
      { runId, itemId: item.id, version: item.version, action }
    )
  }
  const review = async (at: string) => {
    f.moveTo(at)
    await f.review(runId)
    return f.advance(runId, 'review')
  }
  /** The host goes away while Fix's check runs again on commit B. */
  const cutOffMidRecheck = async () => {
    let saved = f.read(runId)
    hooks.onRecheck = async () => {
      saved = f.read(runId)
    }
    await review(B)
    hooks.onRecheck = async () => {}
    f.runs.commitRun(saved)
  }
  const rechecks = () => (f.read(runId).stages.fix!.rechecks ?? []).map(({ outcome }) => outcome)
  return { f, runId, hooks, state, act, review, cutOffMidRecheck, rechecks }
}

const retryOf = ({ items }: RecoveryState) =>
  items[0]?.actions.find(({ action }) => action === 'retry')

it('says that the earlier check ran as often as allowed, and leaves one more to the owner', async () => {
  const { f, runId, state, act, review } = await repaired(1, true)
  await review(B)
  expect((await review(C)).outcome).toBe('needs-approval')

  expect((await state()).items).toMatchObject([
    {
      cause: 'rechecks_exhausted',
      evidence: [{ kind: 'question' }, { kind: 'earlier-check', id: 'fix', state: 'available' }]
    }
  ])
  expect(retryOf(await state())).toMatchObject({ available: false, reason: 'answer-in-needs-you' })
  const runs = f.runSnapshot.mock.calls.length
  expect(await act('retry')).toMatchObject({ status: 'refused' })
  expect(await act('reconcile')).toMatchObject({ status: 'applied' })
  expect(f.runSnapshot.mock.calls).toHaveLength(runs)
  expect(f.cards(runId)).toHaveLength(1)
})

it('says that an earlier check is running again, and starts no second one', async () => {
  const { hooks, state, act, review, rechecks } = await repaired(3, false)
  let during: RecoveryState | undefined
  let answer: Awaited<ReturnType<typeof act>> | undefined
  hooks.onRecheck = async () => {
    during = await state()
    answer = await act('retry')
  }
  expect((await review(B)).outcome).toBe('passed')

  expect(during?.items).toMatchObject([
    { cause: 'recheck_running', evidence: [{ kind: 'check-result' }, { kind: 'recheck' }] }
  ])
  expect(answer?.status).toBe('refused')
  expect(rechecks()).toEqual(['passed'])
})

it('counts a repeat that a restart cut off when a person runs the check again', async () => {
  const { f, state, act, cutOffMidRecheck, rechecks } = await repaired(1, false)
  await cutOffMidRecheck()
  expect((await state()).items).toMatchObject([
    { cause: 'check_interrupted', evidence: [{ kind: 'check-result' }, { kind: 'recheck' }] }
  ])
  const runs = f.runSnapshot.mock.calls.length

  expect(await act('retry')).toMatchObject({
    status: 'applied',
    checkResult: 'needs-approval',
    recovery: { items: [{ cause: 'rechecks_exhausted' }] }
  })
  expect(f.runSnapshot.mock.calls).toHaveLength(runs)
  expect(rechecks()).toEqual(['interrupted'])
})

it('names the earlier check when that is why a check that a person repeated failed', async () => {
  const { state, act, cutOffMidRecheck, rechecks } = await repaired(3, true)
  await cutOffMidRecheck()

  expect(await act('retry')).toMatchObject({ status: 'applied', checkResult: 'failed' })
  expect(rechecks()).toEqual(['interrupted', 'failed'])
  expect((await state()).items).toMatchObject([
    { cause: 'earlier_check_unreported', evidence: [{ kind: 'earlier-check', id: 'fix' }] }
  ])
})

it('never says that an earlier check failed when it could not be repeated', async () => {
  const { f, runId, state, review } = await repaired(3, false)
  await review(A)
  f.dirty.add('service')
  expect((await f.advance(runId, 'draft-pr')).outcome).toBe('needs-approval')

  expect((await state()).items).toMatchObject([
    {
      cause: 'earlier_check_unconfirmed',
      evidence: [{ kind: 'question' }, { kind: 'earlier-check', id: 'fix' }]
    }
  ])
  await f.answer(runId, 'draft-pr', 'approve')
  expect((await state()).items).toEqual([])
})
