import type { RecoveryOutcome, RecoveryState } from '@quirky/plugin-sdk/recovery-state'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BackgroundTickClock } from '../../plugins/pipelines/src/engine/background-tick-clock'
import { recoverRun } from '../../plugins/pipelines/src/engine/run-recovery-actions'
import { describeRunRecovery } from '../../plugins/pipelines/src/engine/run-recovery-state'
import type { WorkstreamsScopePort } from '../../plugins/pipelines/src/engine/scope-port'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate
} from './helpers/one-off-pipeline-run'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  closeOneOffPipelineRuns()
})

const clock = new BackgroundTickClock(0)

function look(f: OneOffPipelineRun): RecoveryState {
  return describeRunRecovery(f.runs, f.run, {
    caller: 'desktop',
    wait: { state: 'none' },
    clock,
    nowMs: f.nowMs
  })
}

/** A restart cut the check off, so nobody has its result. */
async function cutOff(gate: typeof shellGate = { ...shellGate, attempts: 3 }) {
  const f = new OneOffPipelineRun()
  await f.start({ gate })
  const { run } = f
  run.stages.build!.status = 'checking-gate'
  f.runs.commitRun(run, run.revision)
  return f
}

function retry(f: OneOffPipelineRun, scope?: WorkstreamsScopePort): Promise<RecoveryOutcome> {
  const item = look(f).items[0]!
  return recoverRun(
    {
      runs: f.runs,
      engine: f.engine,
      scope: scope ?? f.scope,
      clock,
      guard: f.guard,
      caller: 'desktop'
    },
    projectKey,
    { runId: f.runId, itemId: item.id, version: item.version, action: 'retry' }
  )
}

const offersRetry = (recovery: RecoveryState | null) =>
  recovery?.items[0]?.actions.find(({ action }) => action === 'retry')?.available

it.each([
  ['fails', (f: OneOffPipelineRun) => (f.output = '1 test failed'), 'failed'],
  ['times out', (f: OneOffPipelineRun) => (f.checkTimesOut = true), 'check-error']
])(
  'keeps saying why the run waits when the retried check %s',
  async (_name, breakCheck, result) => {
    const f = await cutOff()
    breakCheck(f)

    const answer = await retry(f)
    expect(answer).toMatchObject({
      status: 'applied',
      checkResult: result,
      recovery: { items: [{ cause: 'check_unreported', uncertainty: 'none' }] }
    })
    expect(offersRetry(answer.recovery)).toBe(true)
    await f.tick()
    expect(f.starts).toHaveLength(1)
    expect(look(f).items).toMatchObject([{ cause: 'check_unreported' }])

    // its own agent hears the next result, so nothing is left to say.
    await f.handOver(0)
    expect(look(f).items).toEqual([])
  }
)

it('ends the wait once a later retry passes', async () => {
  const f = await cutOff()
  f.output = '1 test failed'
  await retry(f)
  f.output = ''
  vi.setSystemTime(Date.now() + 31_000)

  expect(await retry(f)).toMatchObject({
    status: 'applied',
    checkResult: 'passed',
    recovery: { items: [] }
  })
  expect(f.run.stages.build?.status).toBe('passed')
})

it('leaves the check cut off when the workstream drops before it starts again', async () => {
  const f = await cutOff()
  const before = f.run
  const { get } = f.scope
  f.scope.get = async () => {
    throw new Error('peer_offline')
  }

  await expect(retry(f, { ...f.scope, get })).rejects.toThrow('peer_offline')
  expect(f.run).toEqual(before)
  expect(look(f).items).toMatchObject([{ cause: 'check_interrupted' }])
  expect(offersRetry(look(f))).toBe(true)
})

it('asks one question when the retried check uses up the last attempt', async () => {
  const f = await cutOff(shellGate)
  f.output = '1 test failed'

  expect(await retry(f)).toMatchObject({ checkResult: 'failed' })
  expect(f.pendingDecision?.kind).toBe('attempts-exhausted')
  await f.answer('keep-trying')
  expect(f.starts).toHaveLength(2)
  expect(look(f).items).toEqual([])
})
