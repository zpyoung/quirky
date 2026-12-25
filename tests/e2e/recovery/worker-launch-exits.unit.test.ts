import { expect, it } from 'vitest'
import { z } from 'zod'
import { LAUNCH_EXITS, type Loss } from './exit-boundaries'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  advanceStage,
  answerOnlyDecision,
  boundLaunch,
  createPipeline,
  gatedOneOff,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  onlyRun,
  runBackgroundWork,
  startOneOff,
  WORK_TARGETS,
  type WorkTarget
} from './plugin-work-routes'
import { recordObservation, type RecoveryObservation } from './recovery-observation'
import { assertStartedWorkHasOneSession, countWork, type WorkCounters } from './work-counters'

const openHost = recoveryHosts()
const LEASE_TTL_MS = 60 * 60_000

async function hostWithPipeline(target: WorkTarget): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await createPipeline(host, target.projectKey)
  return host
}

/** Loses the first stage's launch at one boundary while the one-off is starting. */
async function startAndLose(
  host: PluginRecoveryHost,
  target: WorkTarget,
  boundary: string,
  loss: Loss
): Promise<void> {
  const lost = host.boundaries.arm(boundary, loss)
  const starting = startOneOff(host, target, 'start-1')
  if (loss === 'host') {
    const interrupted = expect(starting).rejects.toThrow('quirky.pipelines] worker')
    await lost
    host.restart()
    await interrupted
  } else {
    // The launch may have happened, so the caller hears that the run is not confirmed.
    expect(await starting).toMatchObject({
      status: expect.stringMatching(/^(unconfirmed|started)$/)
    })
    await lost
  }
}

/** The background job retries by itself; then the owner repeats the same start. */
async function retryEveryWay(
  host: PluginRecoveryHost,
  target: WorkTarget,
  reported: 'started' | 'unconfirmed' = 'started'
): Promise<WorkCounters> {
  await runBackgroundWork(host)
  const afterJobs = countWork(host, target.projectKey)
  expect(await startOneOff(host, target, 'start-1')).toMatchObject({ status: reported })
  expect(countWork(host, target.projectKey)).toEqual(afterJobs)
  expect(await startOneOff(host, target, 'start-2')).toMatchObject({ code: 'one_off_run_active' })
  expect(countWork(host, target.projectKey)).toEqual(afterJobs)
  return afterJobs
}

async function launchOf(host: PluginRecoveryHost, target: WorkTarget): Promise<unknown> {
  const run = onlyRun(host, target.projectKey)
  const { value } = z.object({ value: z.object({ launch: z.unknown() }) }).parse(
    await host.invoke(
      'pipelines',
      'tools.dispatch',
      {
        method: 'call',
        projectKey: target.projectKey,
        name: 'runs_get',
        input: { runId: run.runId }
      },
      target.caller
    )
  )
  return value.launch
}

function record(
  observation: Pick<RecoveryObservation, 'owner' | 'exit' | 'lost' | 'outcome' | 'counters'>
): void {
  recordObservation({ request: 'one-off worker', ...observation })
}

/** What reached the agent boundary once the retries are over, and what the run names. */
const AFTER_RETRIES = {
  'before intent': { launchRequests: 1, sessionsStarted: 1, sessionsBoundToRuns: 1 },
  // the fixture's ledger has no claim yet, so the replay starts it. The real one claims first.
  'after intent': { launchRequests: 2, sessionsStarted: 1, sessionsBoundToRuns: 1 },
  'after the side effect': { sessionsStarted: 1, sessionsBoundToRuns: 0 },
  'before acknowledgement': { launchRequests: 1, sessionsStarted: 1, sessionsBoundToRuns: 1 }
} as const

const hostExits = WORK_TARGETS.flatMap((target) =>
  LAUNCH_EXITS.map((exit) => ({ target, owner: target.name, ...exit }))
)

it.each(hostExits)(
  'starts no second worker after a host exit $point in a $owner',
  async ({ target, owner, point, boundary }) => {
    const host = await hostWithPipeline(target)
    await startAndLose(host, target, boundary, 'host')
    const unresolved = point === 'after the side effect'
    const counters = await retryEveryWay(host, target, unresolved ? 'unconfirmed' : 'started')

    expect(counters).toMatchObject({ runsCreated: 1, ...AFTER_RETRIES[point] })
    if (unresolved) {
      expect(await launchOf(host, target)).toMatchObject({ state: 'unknown' })
      host.agents.deliverLaunchEvidence()
      const bound = await retryEveryWay(host, target)
      expect(() => assertStartedWorkHasOneSession('started', bound)).not.toThrow()
    } else {
      expect(() => assertStartedWorkHasOneSession('started', counters)).not.toThrow()
    }
    expect(await launchOf(host, target)).toMatchObject({ state: 'confirmed' })
    record({
      owner,
      exit: point,
      lost: 'host',
      outcome: unresolved
        ? 'held as unconfirmed, late evidence binds the same session'
        : 'one session, bound to the run',
      counters: countWork(host, target.projectKey)
    })
  }
)

it('does not call a saved run started before its stage launch was saved', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  // the run is applied and reported, and nothing about its agent is saved yet.
  await startAndLose(
    host,
    LOCAL_FOLDER,
    'quirky.pipelines requests.send scope.report requested',
    'host'
  )

  expect(await startOneOff(host, LOCAL_FOLDER, 'start-1')).toMatchObject({
    status: 'unconfirmed',
    launch: { state: 'pending' }
  })
  expect(countWork(host, LOCAL_FOLDER.projectKey)).toMatchObject({
    runsCreated: 1,
    launchRequests: 0
  })
  const counters = await retryEveryWay(host, LOCAL_FOLDER)
  expect(() => assertStartedWorkHasOneSession('started', counters)).not.toThrow()
  expect(await launchOf(host, LOCAL_FOLDER)).toMatchObject({ state: 'confirmed' })
})

it('keeps the bound worker of a one-off after a clean host restart', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  await startOneOff(host, LOCAL_FOLDER, 'start-1')
  host.restart()
  const counters = await retryEveryWay(host, LOCAL_FOLDER)

  expect(() => assertStartedWorkHasOneSession('started', counters)).not.toThrow()
  expect(counters).toMatchObject({ runsCreated: 1, launchRequests: 1 })
  record({
    owner: LOCAL_FOLDER.name,
    exit: 'none',
    lost: 'host',
    outcome: 'run keeps its one session',
    counters
  })
})

const RECOVERED: { point: string; boundary: string; loss: Loss; launchRequests: number }[] = [
  {
    point: 'before intent',
    boundary: 'quirky.workstreams sessions.launch requested',
    loss: 'worker',
    launchRequests: 1
  },
  {
    point: 'before intent',
    boundary: 'quirky.workstreams sessions.launch requested',
    loss: 'reply',
    launchRequests: 1
  },
  {
    point: 'after intent',
    boundary: 'agent.launchReplay requested',
    loss: 'reply',
    launchRequests: 2
  }
]

it.each(RECOVERED)(
  'binds one worker by itself after losing the $loss $point',
  async ({ point, boundary, loss, launchRequests }) => {
    const host = await hostWithPipeline(LOCAL_FOLDER)
    await startAndLose(host, LOCAL_FOLDER, boundary, loss)
    expect(countWork(host, LOCAL_FOLDER.projectKey).sessionsStarted).toBe(0)
    const counters = await retryEveryWay(host, LOCAL_FOLDER)

    expect(() => assertStartedWorkHasOneSession('started', counters)).not.toThrow()
    expect(counters).toMatchObject({ runsCreated: 1, launchRequests })
    record({
      owner: LOCAL_FOLDER.name,
      exit: point,
      lost: loss,
      outcome: 'background job starts and binds one session',
      counters
    })
  }
)

it.each(['worker', 'reply'] as const)(
  'binds the running session when the launch answer is lost with the %s',
  async (loss) => {
    const host = await hostWithPipeline(LOCAL_FOLDER)
    await startAndLose(host, LOCAL_FOLDER, 'quirky.workstreams sessions.launch answered', loss)
    const counters = await retryEveryWay(host, LOCAL_FOLDER)

    expect(counters).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })
    expect(() => assertStartedWorkHasOneSession('started', counters)).not.toThrow()
    record({
      owner: LOCAL_FOLDER.name,
      exit: 'before acknowledgement',
      lost: loss,
      outcome: 'the recorded session is bound past the worker limit',
      counters
    })
  }
)

it('holds a launch with no evidence, then binds the original session when it arrives late', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  await startAndLose(host, LOCAL_FOLDER, 'agent.launchReplay performed', 'reply')
  await runBackgroundWork(host)
  const held = countWork(host, LOCAL_FOLDER.projectKey)
  expect(held).toMatchObject({ sessionsStarted: 1, sessionsBoundToRuns: 0 })
  // The job asked again by itself, so the refusal is what kept the count at one.
  expect(held.launchRequests).toBeGreaterThan(1)
  expect(await launchOf(host, LOCAL_FOLDER)).toMatchObject({ state: 'unknown' })
  expect(await startOneOff(host, LOCAL_FOLDER, 'start-1')).toMatchObject({ status: 'unconfirmed' })

  host.agents.deliverLaunchEvidence()
  const counters = await retryEveryWay(host, LOCAL_FOLDER)
  expect(() => assertStartedWorkHasOneSession('started', counters)).not.toThrow()
  record({
    owner: LOCAL_FOLDER.name,
    exit: 'after the side effect',
    lost: 'reply',
    outcome: 'held as unknown, late evidence binds the same session',
    counters
  })
})

it('binds the running session when its evidence arrives after the lease hour', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  await startAndLose(host, LOCAL_FOLDER, 'agent.launchReplay performed', 'reply')
  host.advance(LEASE_TTL_MS + 1)
  host.agents.deliverLaunchEvidence()
  const counters = await retryEveryWay(host, LOCAL_FOLDER)

  expect(() => assertStartedWorkHasOneSession('started', counters)).not.toThrow()
  expect(counters).toMatchObject({ runsCreated: 1, launchRequests: 2 })
  record({
    owner: LOCAL_FOLDER.name,
    exit: 'after the side effect',
    lost: 'lease',
    outcome: 'lease renewed, late evidence binds the same session',
    counters
  })
})

it('gives rejected work to one new agent in the next round after losing its launch answer', async () => {
  const host = await openHost()
  const { projectKey, caller } = LOCAL_WORKTREE
  const { runId } = await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
  const stage = () => onlyRun(host, projectKey).stages['tech-spec']!
  const handOver = () => advanceStage(host, LOCAL_WORKTREE, runId, 'tech-spec')
  await answerOnlyDecision(host, projectKey, 'approve')
  await runBackgroundWork(host)
  await handOver()
  await runBackgroundWork(host)
  const judgedRound = stage().round
  await host.invoke(
    'pipelines',
    'tools.dispatch',
    {
      method: 'call',
      projectKey,
      name: 'stage_verdict',
      input: {
        runId,
        stageId: 'tech-spec',
        launch: boundLaunch(host, projectKey, runId, 'tech-spec'),
        status: 'fail',
        summary: 'tech.md names no file.'
      }
    },
    caller
  )
  await handOver()
  const lost = host.boundaries.arm('quirky.workstreams sessions.launch answered', 'reply')
  await runBackgroundWork(host)
  await lost
  await runBackgroundWork(host)

  expect(stage()).toMatchObject({
    round: judgedRound + 1,
    sessions: [{ role: 'work' }, { role: 'check' }, { role: 'work' }]
  })
  expect(countWork(host, projectKey)).toMatchObject({ sessionsStarted: 4, launchRequests: 4 })
})
