import { expect, it } from 'vitest'
import { LAUNCH_EXITS } from './exit-boundaries'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  createPipeline,
  launchStageWorker,
  LOCAL_FOLDER,
  runBackgroundWork,
  startOneOffByHand,
  WORK_TARGETS,
  type WorkTarget
} from './plugin-work-routes'
import { recordObservation } from './recovery-observation'
import { countWork } from './work-counters'

const openHost = recoveryHosts()
const LEASE_TTL_MS = 60 * 60_000

async function runningOneOff(target: WorkTarget): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await createPipeline(host, target.projectKey)
  expect(await startOneOffByHand(host, target, 'start-1')).toMatchObject({ status: 'started' })
  return host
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
  'launches no second worker after a host exit $point in a $owner',
  async ({ target, owner, point, boundary }) => {
    const { projectKey } = target
    const host = await runningOneOff(target)
    const exited = host.boundaries.arm(boundary, 'host')
    const interrupted = expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow()
    await exited
    host.restart()
    await interrupted
    await runBackgroundWork(host)

    const counters = countWork(host, projectKey)
    expect(counters).toMatchObject({ runsCreated: 1, sessionsBoundToRuns: 0, ...REACHED[point] })

    // The run lease lived in the exited host, so even an owner's own retry is refused.
    await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow(
      'worker_start_refused:scope_denied'
    )
    expect(countWork(host, projectKey)).toEqual(counters)
    recordObservation({
      request: 'one-off worker',
      owner,
      exit: point,
      lost: 'host',
      outcome:
        counters.sessionsStarted === 0
          ? 'nothing started, retry refused'
          : 'one session runs unbound, retry refused',
      counters
    })
  }
)

it('refuses a worker for an idle one-off after a clean host restart', async () => {
  const host = await runningOneOff(LOCAL_FOLDER)
  host.restart()
  await expect(launchStageWorker(host, LOCAL_FOLDER.projectKey, 'stage-1')).rejects.toThrow(
    'worker_start_refused:scope_denied'
  )
  const counters = countWork(host, LOCAL_FOLDER.projectKey)
  expect(counters).toMatchObject({ runsCreated: 1, launchRequests: 0, sessionsStarted: 0 })
  recordObservation({
    request: 'one-off worker',
    owner: LOCAL_FOLDER.name,
    exit: 'none',
    lost: 'host',
    outcome: 'run stays active, cannot start a worker',
    counters
  })
})

it('launches once when the Workstreams worker exits before asking', async () => {
  const { projectKey, name: owner } = LOCAL_FOLDER
  const host = await runningOneOff(LOCAL_FOLDER)
  const exited = host.boundaries.arm('quirky.workstreams sessions.launch requested', 'worker')
  await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow()
  await exited
  await runBackgroundWork(host)
  expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 0, sessionsStarted: 0 })

  await launchStageWorker(host, projectKey, 'stage-1')
  const counters = countWork(host, projectKey)
  expect(counters).toMatchObject({ launchRequests: 1, sessionsStarted: 1, sessionsBoundToRuns: 1 })
  recordObservation({
    request: 'one-off worker',
    owner,
    exit: 'before intent',
    lost: 'worker',
    outcome: 'retry starts and binds one session',
    counters
  })
})

it.each(['worker', 'reply'] as const)(
  'refuses a retry instead of starting again when the launch answer is lost with the %s',
  async (loss) => {
    const { projectKey, name: owner } = LOCAL_FOLDER
    const host = await runningOneOff(LOCAL_FOLDER)
    const lost = host.boundaries.arm('quirky.workstreams sessions.launch answered', loss)
    await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow()
    await lost
    await runBackgroundWork(host)

    // The lease counts the running session before the recorded launch is looked up.
    await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow(
      'worker_start_refused:worker_limit_reached'
    )
    const counters = countWork(host, projectKey)
    expect(counters).toMatchObject({
      launchRequests: 1,
      sessionsStarted: 1,
      sessionsBoundToRuns: 0
    })
    recordObservation({
      request: 'one-off worker',
      owner,
      exit: 'before acknowledgement',
      lost: loss,
      outcome: 'one session runs unbound, retry refused',
      counters
    })
  }
)

it('binds the original session when launch evidence arrives late', async () => {
  const { projectKey, name: owner } = LOCAL_FOLDER
  const host = await runningOneOff(LOCAL_FOLDER)
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow()
  await lost
  await runBackgroundWork(host)
  expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })

  await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow(
    'Launch outcome unknown'
  )
  host.agents.deliverLaunchEvidence()
  await expect(launchStageWorker(host, projectKey, 'stage-1')).resolves.toMatchObject({
    status: 'started',
    sessionId: [...host.agents.sessions.keys()][0]
  })
  const counters = countWork(host, projectKey)
  expect(counters).toMatchObject({ sessionsStarted: 1, sessionsBoundToRuns: 1 })
  recordObservation({
    request: 'one-off worker',
    owner,
    exit: 'after the side effect',
    lost: 'reply',
    outcome: 'held as unknown, late evidence binds the same session',
    counters
  })
})

it('starts nothing once the run lease has expired, even with late evidence', async () => {
  const { projectKey, name: owner } = LOCAL_FOLDER
  const host = await runningOneOff(LOCAL_FOLDER)
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow()
  await lost
  host.advance(LEASE_TTL_MS + 1)
  host.agents.deliverLaunchEvidence()
  await runBackgroundWork(host)

  await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow(
    'worker_start_refused:scope_inactive'
  )
  const counters = countWork(host, projectKey)
  expect(counters).toMatchObject({ launchRequests: 1, sessionsStarted: 1, sessionsBoundToRuns: 0 })
  recordObservation({
    request: 'one-off worker',
    owner,
    exit: 'after the side effect',
    lost: 'lease',
    outcome: 'one session runs unbound, retry refused',
    counters
  })
})
