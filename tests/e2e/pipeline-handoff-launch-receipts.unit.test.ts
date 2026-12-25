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

it('confirms the start that an agent names in its report before the report counts', async () => {
  const f = await startWithLostReply()
  await expect(
    f.engine.advanceStage(projectKey, { runId: f.runId, stageId: 'build' })
  ).rejects.toThrow('stage_worker_unconfirmed')
  expect(accepts(f, 0)).toBe('unconfirmed')
  f.output = 'one failure'
  expect((await f.handOver(0)).outcome).toBe('failed')
  expect(f.starts[1]).toEqual(f.starts[0])
  expect(f.stage.sessions).toMatchObject([{ attempt: 1, launchOperationId: launchId(f, 0) }])

  await f.tick()
  expect(accepts(f, 0)).toBe('stale')
  expect(accepts(f, 2)).toBe('accepted')
})

it('has its work reviewed by another model family when its report confirmed the start', async () => {
  const f = new OneOffPipelineRun()
  f.workstreams.faults.failNextStartWorkerWithTimeout = true
  await f.start(
    {
      gate: { kind: 'reviewer' },
      rounds: {
        mode: 'check-then-fix',
        max: 3,
        check: {
          prompt: 'Review it.',
          handoff: { policy: 'clean' },
          cast: { primary: { kind: 'rule', rule: 'different-family' }, fallbacks: [] }
        },
        fix: {}
      }
    },
    undefined,
    [{ id: 'write', name: 'Write', prompt: 'Write it.', ...STAGE }]
  )
  expect((await f.handOver(0)).outcome).toBe('passed')
  await f.tick()
  expect(f.pendingDecision?.kind).toBe('cast-fallback')
  expect(f.stage.sessions).toEqual([])
})

/** Every ask gets no answer until `answers` is set, although an agent started at the first one. */
async function untilOwnerIsAsked(stage: Parameters<OneOffPipelineRun['start']>[0] = STAGE) {
  const f = new OneOffPipelineRun()
  const { startWorker } = f.scope
  const host = { answers: false }
  f.scope.startWorker = async (project, request) => {
    const started = await startWorker(project, request)
    if (!host.answers) {
      throw new Error('outcome unknown')
    }
    return started
  }
  await f.start(stage)
  for (let tick = 0; tick < 4; tick += 1) {
    await f.tick()
  }
  expect(f.pendingDecision?.degradedReasons).toEqual(['start_not_confirmed'])
  return { f, host }
}

it.each([true, false])(
  'asks for a given-up start one last time and then drops its text, answered: %s',
  async (answers) => {
    const { f, host } = await untilOwnerIsAsked()
    const given = f.starts[0]
    expect(JSON.stringify(receipt(f, 0)?.payload)).toContain('Work only in')
    host.answers = answers
    await f.answer('try-again')
    expect(f.starts[5]).toEqual(given)
    expect(launchId(f, 6)).not.toBe(given?.operationId)
    expect(f.starts).toHaveLength(7)
    expect(receipt(f, 0)?.status).toBe(answers ? 'succeeded' : 'unknown')
    expect(JSON.stringify(receipt(f, 0)?.payload)).not.toContain('Work only in')
    expect(f.stage).not.toHaveProperty('givenUpStart')
    expect(f.run.authorFamiliesByMember).toEqual({ [given?.memberKey ?? '']: ['claude'] })

    host.answers = true
    await f.tick()
    expect(f.stage.sessions).toMatchObject([{ launchOperationId: launchId(f, 6) }])
    expect(accepts(f, 0)).toBe('stale')
  }
)

it('leaves an agent to the card that already asks whether to replace it', async () => {
  const { f, host } = await untilOwnerIsAsked()
  host.answers = true
  await expect(f.handOver(0)).rejects.toThrow('stage_worker_unconfirmed')
  expect(f.stage.sessions).toEqual([])
  await f.answer('try-again')
  expect(f.stage.sessions).toMatchObject([{ launchOperationId: launchId(f, 6) }])
})

it('holds the next stage while the owner was never told of an agent nobody can stop', async () => {
  const f = new OneOffPipelineRun()
  const { startWorker } = f.scope
  const review = {
    id: 'review',
    name: 'Review',
    gate: { kind: 'reviewer' },
    rounds: {
      mode: 'check-then-fix',
      max: 1,
      check: { prompt: 'Review it.', handoff: { policy: 'clean' } },
      fix: {}
    }
  } as const
  f.scope.startWorker = async (project, request) => {
    await startWorker(project, request)
    throw new Error('outcome unknown')
  }
  await f.start({}, undefined, [review])
  // the owner's own verdict needs no agent, so it can move a stage on past one.
  await f.reject(null, 'Not good enough.')
  await f.answer('accept')
  expect(f.run.currentStageId).toBe('build')
  await f.tick()
  expect(new Set(f.starts.map(({ operationId }) => operationId)).size).toBe(1)

  f.scope.startWorker = startWorker
  await f.tick()
  expect(f.starts.at(-2)).toEqual(f.starts[0])
  expect(f.stage.sessions).toHaveLength(1)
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
