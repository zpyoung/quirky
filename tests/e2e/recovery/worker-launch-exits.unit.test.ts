import { expect, it } from 'vitest'
import { LAUNCH_EXITS, type Loss } from './exit-boundaries'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  createPipeline,
  LOCAL_FOLDER,
  runBackgroundWork,
  startOneOff,
  WORK_TARGETS,
  type WorkTarget
} from './plugin-work-routes'
import { recordObservation, type RecoveryObservation } from './recovery-observation'
import { assertStartedWorkHasOneSession, countWork, type WorkCounters } from './work-counters'

const openHost = recoveryHosts()
const LEASE_TTL_MS = 60 * 60_000
const UNBOUND = /Reported started with 1 run, 0 bound/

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
    // The launch may have happened, so the caller hears that the run started.
    expect(await starting).toMatchObject({ status: 'started' })
    await lost
  }
}

/** The background job retries by itself; then the owner repeats the same start. */
async function retryEveryWay(host: PluginRecoveryHost, target: WorkTarget): Promise<WorkCounters> {
  await runBackgroundWork(host)
  const afterJobs = countWork(host, target.projectKey)
  expect(await startOneOff(host, target, 'start-1')).toMatchObject({ status: 'started' })
  expect(countWork(host, target.projectKey)).toEqual(afterJobs)
  expect(await startOneOff(host, target, 'start-2')).toMatchObject({ code: 'one_off_run_active' })
  expect(countWork(host, target.projectKey)).toEqual(afterJobs)
  return afterJobs
}

function record(
  observation: Pick<RecoveryObservation, 'owner' | 'exit' | 'lost' | 'outcome' | 'counters'>
): void {
  recordObservation({ request: 'one-off worker', ...observation })
}

/** Whether a launch had reached the agent boundary, and whether it had started a session. */
const REACHED = {
  'before intent': { launchRequests: 0, sessionsStarted: 0 },
  'after intent': { launchRequests: 1, sessionsStarted: 0 },
  'after the side effect': { launchRequests: 1, sessionsStarted: 1 },
  'before acknowledgement': { launchRequests: 1, sessionsStarted: 1 }
} as const

const hostExits = WORK_TARGETS.flatMap((target) =>
  LAUNCH_EXITS.map((exit) => ({ target, owner: target.name, ...exit }))
)

it.each(hostExits)(
  'starts no second worker after a host exit $point in a $owner',
  async ({ target, owner, point, boundary }) => {
    const host = await hostWithPipeline(target)
    await startAndLose(host, target, boundary, 'host')
    const counters = await retryEveryWay(host, target)

    expect(counters).toMatchObject({ runsCreated: 1, sessionsBoundToRuns: 0, ...REACHED[point] })
    // The run lease lived in the exited host, so the job's own retry is refused every time.
    expect(host.logs.join('\n')).toContain('worker_start_refused:scope_denied')
    expect(() => assertStartedWorkHasOneSession('started', counters)).toThrow(UNBOUND)
    record({
      owner,
      exit: point,
      lost: 'host',
      outcome:
        counters.sessionsStarted === 0
          ? 'reported started, no session and none can start'
          : 'reported started, one session runs unbound',
      counters
    })
  }
)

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
  'leaves the running session unbound when the launch answer is lost with the %s',
  async (loss) => {
    const host = await hostWithPipeline(LOCAL_FOLDER)
    await startAndLose(host, LOCAL_FOLDER, 'quirky.workstreams sessions.launch answered', loss)
    const counters = await retryEveryWay(host, LOCAL_FOLDER)

    // The lease counts the running session before the recorded launch is looked up.
    expect(host.logs.join('\n')).toContain('worker_start_refused:worker_limit_reached')
    expect(counters).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })
    expect(() => assertStartedWorkHasOneSession('started', counters)).toThrow(UNBOUND)
    record({
      owner: LOCAL_FOLDER.name,
      exit: 'before acknowledgement',
      lost: loss,
      outcome: 'reported started, one session runs unbound',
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

it('starts nothing once the run lease has expired, even with late evidence', async () => {
  const host = await hostWithPipeline(LOCAL_FOLDER)
  await startAndLose(host, LOCAL_FOLDER, 'agent.launchReplay performed', 'reply')
  host.advance(LEASE_TTL_MS + 1)
  host.agents.deliverLaunchEvidence()
  const counters = await retryEveryWay(host, LOCAL_FOLDER)

  expect(host.logs.join('\n')).toContain('worker_start_refused:scope_inactive')
  expect(counters).toMatchObject({ launchRequests: 1, sessionsStarted: 1, sessionsBoundToRuns: 0 })
  record({
    owner: LOCAL_FOLDER.name,
    exit: 'after the side effect',
    lost: 'lease',
    outcome: 'reported started, one session runs unbound',
    counters
  })
})
