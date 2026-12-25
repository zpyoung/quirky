import { afterEach, expect, it } from 'vitest'
import { STAGE_LAUNCH } from '../../plugins/pipelines/src/engine/stage-launch-intent'
import {
  checkStageLaunch,
  oneOffLaunchState
} from '../../plugins/pipelines/src/one-off/one-off-launch-state'
import {
  closeOneOffPipelineRuns,
  OneOffPipelineRun,
  projectKey,
  shellGate
} from './helpers/one-off-pipeline-run'

afterEach(closeOneOffPipelineRuns)

const STAGE = { handoff: { policy: 'clean' }, gate: { ...shellGate, attempts: 5 } } as const

const launchId = (f: OneOffPipelineRun, index: number) => f.starts[index]?.operationId ?? ''
const receipt = (f: OneOffPipelineRun, index: number) =>
  f.runs.readEffect(projectKey, launchId(f, index), STAGE_LAUNCH)
const launchState = (f: OneOffPipelineRun) => oneOffLaunchState(f.runs, f.run)
const accepts = (f: OneOffPipelineRun, index: number) =>
  checkStageLaunch(f.runs, f.run, 'build', launchId(f, index))

async function startWithLostReply(): Promise<OneOffPipelineRun> {
  const f = new OneOffPipelineRun()
  f.workstreams.faults.failNextStartWorkerWithTimeout = true
  await f.start(STAGE)
  return f
}

it("keeps a start with a handoff in its launch's receipt until it is answered", async () => {
  const f = await startWithLostReply()
  expect(receipt(f, 0)).toMatchObject({
    status: 'unknown',
    payload: { attempts: 0, round: 0, request: { prompt: f.starts[0]?.prompt } }
  })
  expect(launchState(f)).toMatchObject({ state: 'unknown' })
  expect(f.stage.startingHandoff).toMatchObject({ launch: launchId(f, 0), unanswered: true })

  await f.tick()
  expect(f.starts[1]).toEqual(f.starts[0])
  const [session] = f.stage.sessions
  expect(session).toMatchObject({ launchOperationId: launchId(f, 0), attempt: 1 })
  expect(receipt(f, 0)).toMatchObject({
    status: 'succeeded',
    result: { sessionId: session?.sessionId, bound: 'bound' }
  })
  expect(launchState(f)).toMatchObject({ state: 'confirmed', sessionId: session?.sessionId })
  expect(f.stage.startingHandoff).not.toHaveProperty('launch')
  expect(f.stage.startingHandoff).not.toHaveProperty('unanswered')
})

it('reads whether a start was answered from the receipt alone', async () => {
  const f = await startWithLostReply()
  const saved = f.db.db.prepare('SELECT state_json FROM runs').get()
  expect(JSON.stringify(saved)).not.toContain('unanswered')
  f.runs.settleEffect(projectKey, {
    operationId: launchId(f, 0),
    kind: STAGE_LAUNCH,
    status: 'failed',
    result: { code: 'peer_unreachable', reason: 'offline' }
  })
  expect(f.stage.startingHandoff).not.toHaveProperty('unanswered')
  expect(launchState(f)).toEqual({ state: 'refused', reason: 'offline' })
})

it('shows a refused start as refused, and makes it again under the same ID', async () => {
  const f = new OneOffPipelineRun()
  await f.start(STAGE)
  f.output = 'one failure'
  await f.handOver(0)
  const { startWorker } = f.scope
  f.scope.startWorker = async (_, { operationId }) => {
    f.scope.startWorker = startWorker
    return { status: 'refused', operationId, code: 'peer_unreachable', reason: 'offline' }
  }
  await f.tick()
  expect(launchState(f)).toEqual({ state: 'refused', reason: 'offline' })
  await f.tick()
  expect(launchState(f)).toMatchObject({ state: 'confirmed', attempt: 2 })
  expect(receipt(f, 1)).toMatchObject({ status: 'succeeded', payload: { attempts: 1 } })
})

it('moves an unconfirmed stage only for the agent that names its start', async () => {
  const f = await startWithLostReply()
  await expect(
    f.engine.advanceStage(projectKey, { runId: f.runId, stageId: 'build' })
  ).rejects.toThrow('stage_worker_unconfirmed')
  expect(accepts(f, 0)).toBe('accepted')
  f.output = 'one failure'
  expect((await f.handOver(0)).outcome).toBe('failed')

  // What it reported counts, and its start is still asked for until it is answered.
  await f.tick()
  expect(f.starts[1]).toEqual(f.starts[0])
  expect(f.stage.sessions).toMatchObject([{ attempt: 1 }])
  await f.tick()
  expect(accepts(f, 0)).toBe('stale')
  expect(accepts(f, 2)).toBe('accepted')
})

it('does not name a session for an agent that only ever reported', async () => {
  const f = new OneOffPipelineRun()
  f.scope.startWorker = async (_, request) => {
    f.starts.push(request)
    throw new Error('outcome unknown')
  }
  await f.start({ ...STAGE, gate: { kind: 'reviewer' } })
  await f.reject(0, 'Empty input still fails.')
  for (let tick = 0; tick < 4; tick += 1) {
    await f.tick()
  }
  expect(f.stage.sessions).toHaveLength(1)
  expect(launchState(f)).toEqual({
    state: 'unknown',
    reason: expect.stringContaining('Check Agent sessions')
  })
  expect(receipt(f, 0)?.status).toBe('unknown')
  expect(JSON.stringify(receipt(f, 0)?.payload)).not.toContain('Work only in')
})

it('asks the owner when the saved start cannot be read', async () => {
  const f = await startWithLostReply()
  f.db.db
    .prepare("UPDATE effect_receipts SET payload_json = '{}' WHERE operation_id = ?")
    .run(launchId(f, 0))
  await f.tick()
  expect(f.starts).toHaveLength(1)
  expect(f.pendingDecision).toMatchObject({
    kind: 'handoff-paused',
    degradedReasons: ['start_not_confirmed']
  })
  await f.answer('try-again')
  await f.tick()
  expect(launchId(f, 1)).not.toBe(launchId(f, 0))
  expect(f.stage.sessions).toHaveLength(1)
  expect(launchState(f)).toMatchObject({ state: 'confirmed' })
})

it('repeats a reviewer saved without a report ID in the words it was saved with', async () => {
  const f = new OneOffPipelineRun()
  await f.start({ gate: { kind: 'reviewer' } })
  await f.handOver(0)
  const { startWorker } = f.scope
  f.scope.startWorker = async (_, { operationId }) => {
    f.scope.startWorker = startWorker
    f.db.db
      .prepare(
        "UPDATE effect_receipts SET payload_json = json_set(payload_json, '$.request.prompt', 'Review it.') WHERE operation_id = ?"
      )
      .run(operationId)
    throw new Error('outcome unknown')
  }
  await f.tick()
  await f.tick()
  expect(f.starts[1]).toMatchObject({ role: 'check', prompt: 'Review it.' })
  expect(f.stage.sessions.at(-1)).toMatchObject({
    role: 'check',
    launchOperationId: launchId(f, 1)
  })
  expect(f.stage.sessions.at(-1)).not.toHaveProperty('reportKey')
})
