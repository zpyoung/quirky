import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  oweWorkerStop,
  retryOwedWorkerStops
} from '../../../plugins/workstreams/src/providers/scope-worker-stop'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { PipelineRunStore } from '../../../plugins/pipelines/src/engine/run-store'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  answerOnlyDecision,
  callWorkstreams,
  createPipeline,
  gatedOneOff,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  onlyRun,
  onlyWorkstream,
  runBackgroundWork,
  startOneOff,
  type WorkTarget
} from './plugin-work-routes'
import { readWorkstreams } from './work-counters'

const openHost = recoveryHosts()
const STOP = 'quirky.workstreams sessions.stop'

/** Stops a run parked on its owner gate, so there is a question to close. */
async function gatedHost(): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await gatedOneOff(host, LOCAL_WORKTREE)
  return host
}

async function startedOneOff(target: WorkTarget = LOCAL_WORKTREE): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await createPipeline(host, target.projectKey)
  await startOneOff(host, target, 'start-1')
  return host
}

function stopRun(host: PluginRecoveryHost, target: WorkTarget = LOCAL_WORKTREE) {
  return host.invoke('pipelines', 'panel.action', {
    projectKey: target.projectKey,
    action: 'oneOff.stop',
    payload: { runId: onlyRun(host, target.projectKey).runId }
  })
}

function failStops(host: PluginRecoveryHost): void {
  host.intercepts.set(STOP, () => {
    throw new Error('peer_offline')
  })
}

function agentsOpen(host: PluginRecoveryHost): boolean[] {
  return [...host.agents.sessions.values()].map((session) => session.open)
}

function stopRequests(host: PluginRecoveryHost): number {
  return host.boundaries.trace.filter((boundary) => boundary === `${STOP} requested`).length
}

/** What Workstreams holds for the one-off: its claim and its agents. */
function held(host: PluginRecoveryHost, target: WorkTarget = LOCAL_WORKTREE) {
  const workstream = onlyWorkstream(host, target.projectKey)
  return {
    status: workstream.status,
    agentsUnstopped: workstream.sessions.filter((session) => !session.stoppedAt).length
  }
}

function awaitsRelease(host: PluginRecoveryHost, target: WorkTarget = LOCAL_WORKTREE): boolean {
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  try {
    return new PipelineRunStore(db).listPendingFinalizations(target.projectKey).length > 0
  } finally {
    db.db.close()
  }
}

it.each([LOCAL_FOLDER, LOCAL_WORKTREE])(
  'stops the agent before freeing the workspace of a stopped run in a $name',
  async (target) => {
    const host = await startedOneOff(target)

    await stopRun(host, target)

    expect(agentsOpen(host)).toEqual([false])
    expect(held(host, target)).toEqual({ status: 'archived', agentsUnstopped: 0 })
    expect(awaitsRelease(host, target)).toBe(false)
  }
)

it('keeps the workspace held until a later tick can stop the agent', async () => {
  const host = await gatedHost()
  failStops(host)

  await stopRun(host)
  await runBackgroundWork(host)

  expect(onlyRun(host, LOCAL_WORKTREE.projectKey).status).toBe('stopped')
  expect(agentsOpen(host)).toEqual([true])
  expect(held(host)).toEqual({ status: 'active', agentsUnstopped: 1 })
  expect(awaitsRelease(host)).toBe(true)
  expect(await startOneOff(host, LOCAL_WORKTREE, 'start-2')).toMatchObject({ status: 'refused' })
  // the run is over, so no question of its can still be answered.
  expect(
    onlyWorkstream(host, LOCAL_WORKTREE.projectKey).decisions.filter(
      (decision) => decision.state === 'waiting-on-you'
    )
  ).toEqual([])

  host.intercepts.delete(STOP)
  await runBackgroundWork(host)

  expect(agentsOpen(host)).toEqual([false])
  expect(held(host)).toEqual({ status: 'archived', agentsUnstopped: 0 })
  expect(awaitsRelease(host)).toBe(false)
})

it('frees the workspace when the host no longer knows the session', async () => {
  const host = await startedOneOff()
  host.intercepts.set(STOP, () => ({ status: 'not_found' }))

  await stopRun(host)

  expect(held(host)).toEqual({ status: 'archived', agentsUnstopped: 0 })
})

it('asks for no further stop when Stop is pressed again after one worked', async () => {
  const host = await startedOneOff()
  failStops(host)
  await stopRun(host)
  host.intercepts.delete(STOP)
  await stopRun(host)
  const asked = stopRequests(host)

  await stopRun(host)

  expect(asked).toBe(2)
  expect(stopRequests(host)).toBe(asked)
  expect(held(host)).toEqual({ status: 'archived', agentsUnstopped: 0 })
})

it('stops on a later tick an agent that started while its run was being stopped', async () => {
  const host = await openHost()
  await createPipeline(host, LOCAL_FOLDER.projectKey)
  const launching = host.boundaries.hold('agent.launchReplay performed')
  const starting = startOneOff(host, LOCAL_FOLDER, 'start-1')
  await launching.reached
  await stopRun(host, LOCAL_FOLDER)
  failStops(host)
  launching.release()
  await starting
  expect(agentsOpen(host)).toEqual([true])

  host.intercepts.delete(STOP)
  await runBackgroundWork(host)

  expect(agentsOpen(host)).toEqual([false])
  const asked = stopRequests(host)
  await runBackgroundWork(host)
  expect(stopRequests(host)).toBe(asked)
})

it('leaves the agent running when its run finishes', async () => {
  const host = await openHost()
  await gatedOneOff(host, LOCAL_WORKTREE)

  await answerOnlyDecision(host, LOCAL_WORKTREE.projectKey, 'approve')
  await runBackgroundWork(host)

  expect(onlyRun(host, LOCAL_WORKTREE.projectKey).status).toBe('completed')
  expect(held(host).status).toBe('archived')
  expect(agentsOpen(host)).toEqual([true])
  expect(stopRequests(host)).toBe(0)
})

it('keeps the workspace held while a first stop is unanswered on a host that answers a second', async () => {
  const host = await startedOneOff()
  let fail: ((error: Error) => void) | undefined
  let asked = 0
  // an older host: the first stop hid the chat, so any later one reads as already stopped.
  host.intercepts.set(STOP, () =>
    ++asked === 1
      ? new Promise((_resolve, reject) => {
          fail = reject
        })
      : { status: 'stopped' }
  )
  const stopping = stopRun(host)
  await vi.waitFor(() => expect(fail).toBeDefined())

  host.advance(61_000)
  await host.runJob('pipelines')

  expect(held(host)).toEqual({ status: 'active', agentsUnstopped: 1 })
  fail!(new Error('peer_offline'))
  await stopping
  expect(held(host)).toEqual({ status: 'active', agentsUnstopped: 1 })
})

it('keeps the workspace held for an agent recorded while another was being stopped', async () => {
  const host = await startedOneOff()
  const stop = host.boundaries.hold(`${STOP} requested`)
  const stopping = stopRun(host)
  await stop.reached
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  try {
    const { id } = onlyWorkstream(host, LOCAL_WORKTREE.projectKey)
    const workstream = db.getWorkstream(LOCAL_WORKTREE.projectKey, id)!
    const [first] = workstream.sessions
    workstream.sessions.push({ ...first!, sessionId: 'recorded-late' })
    workstream.revision += 1
    db.updateWorkstreamCas(workstream, workstream.revision - 1)
  } finally {
    db.close()
  }

  stop.release()
  await stopping

  expect(held(host)).toEqual({ status: 'active', agentsUnstopped: 1 })
})

it.each([
  { boundary: `${STOP} requested`, restarted: false },
  { boundary: 'quirky.workstreams executionLeases.update requested', restarted: false },
  // a restarted host has dropped its lease, so the handover takes it again.
  { boundary: 'quirky.workstreams executionLeases.acquire requested', restarted: true }
])(
  'frees the workspace for a new run when Stop lands during a stage handover, at $boundary',
  async ({ boundary, restarted }) => {
    const host = await openHost()
    await gatedOneOff(host, LOCAL_WORKTREE, 'feature')
    await answerOnlyDecision(host, LOCAL_WORKTREE.projectKey, 'approve')
    host.advance(61_000)
    await host.runJob('workstreams')
    if (restarted) {
      host.restart()
    }
    const handover = host.boundaries.hold(boundary)
    const ticking = host.runJob('pipelines')
    await handover.reached
    const stopping = stopRun(host)
    await vi.waitFor(() => expect(onlyRun(host, LOCAL_WORKTREE.projectKey).status).toBe('stopped'))
    // the stop either waits for the handover's own, or has finished before the lease is taken.
    if (boundary !== `${STOP} requested`) {
      await stopping
    }

    handover.release()
    await Promise.all([ticking, stopping])
    await runBackgroundWork(host)

    expect(agentsOpen(host)).not.toContain(true)
    expect(await startOneOff(host, LOCAL_WORKTREE, 'start-2')).toMatchObject({ status: 'started' })
  }
)

it('leaves an owed agent to the Workstream that has since taken it on', async () => {
  const host = await openHost()
  const { projectKey, workspaceId } = LOCAL_FOLDER
  await createPipeline(host, projectKey)
  const launching = host.boundaries.hold('agent.launchReplay performed')
  const starting = startOneOff(host, LOCAL_FOLDER, 'start-1')
  await launching.reached
  await stopRun(host, LOCAL_FOLDER)
  failStops(host)
  launching.release()
  await starting
  const oneOff = onlyWorkstream(host, projectKey)
  await callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create-1',
    name: 'Manual',
    goal: 'Check',
    launchOrchestrator: false
  })
  const manual = () =>
    readWorkstreams(host, projectKey).find((workstream) => workstream.id !== oneOff.id)!
  await callWorkstreams(host, projectKey, 'workstreams_member_attach', {
    id: manual().id,
    expectedRevision: manual().revision,
    workspaceId,
    hostId: 'local',
    label: 'Notes',
    isFolder: true
  })
  expect(manual().sessions).toMatchObject([{ role: 'worker', stoppedAt: null }])

  host.intercepts.delete(STOP)
  await runBackgroundWork(host)

  expect(agentsOpen(host)).toEqual([true])
})

it('keeps an owed stop when saving its failed retry does not land', async () => {
  const db = new WorkstreamsDb(':memory:')
  try {
    oweWorkerStop(db, 'project:a', 'agent-1', 1)
    vi.spyOn(db, 'saveReceipt').mockImplementationOnce(() => {
      throw new Error('database is locked')
    })
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    const sessions = {
      stop: async () => {
        throw new Error('peer_offline')
      }
    }

    await expect(
      retryOwedWorkerStops(db, sessions, 'project:a', Date.now() + 5_000)
    ).rejects.toThrow('database is locked')

    expect(db.listReceipts('project:a', 'scope.stopWorker.owed')).toHaveLength(1)
  } finally {
    db.close()
    vi.restoreAllMocks()
  }
})
