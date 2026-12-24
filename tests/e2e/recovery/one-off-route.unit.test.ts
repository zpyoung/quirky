import { expect, it } from 'vitest'
import {
  approveIssueWork,
  createPipeline,
  launchStageWorker,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  offerIssueWork,
  PIPELINE,
  readIssueRun,
  runBackgroundWork,
  runIssuesJob,
  startOneOffByHand,
  WORK_TARGETS
} from './plugin-work-routes'
import { recoveryHosts } from './plugin-recovery-host'
import { recordObservation } from './recovery-observation'
import { assertStartedWorkHasOneSession, countWork, readRuns } from './work-counters'

const openHost = recoveryHosts()

it('counts an Issues one-off that reports started but has no session as a failure', async () => {
  const host = await openHost()
  const { projectKey, name: owner } = LOCAL_FOLDER
  await createPipeline(host, projectKey)
  const { offerId } = await offerIssueWork(host, projectKey, { action: 'worktree_run' })
  await approveIssueWork(host, offerId)
  await runIssuesJob(host)
  await runBackgroundWork(host)

  expect(await readIssueRun(host, projectKey)).toMatchObject({
    run: { state: 'active' },
    step: 'active'
  })
  const unbound = countWork(host, projectKey)
  expect(unbound).toMatchObject({ runsCreated: 1, launchRequests: 0, sessionsStarted: 0 })
  expect(() => assertStartedWorkHasOneSession('started', unbound)).toThrow(
    'Reported started with 1 run, 0 bound and 0 started sessions'
  )
  recordObservation({
    request: 'Issues one-off',
    owner,
    exit: 'none',
    lost: 'none',
    outcome: 'reported active, no session',
    counters: unbound
  })

  // The same counters pass once a coordinator binds a worker, so the failure above is the gap.
  await launchStageWorker(host, projectKey, 'stage-1')
  const bound = countWork(host, projectKey)
  expect(() => assertStartedWorkHasOneSession('started', bound)).not.toThrow()
  expect(bound).toMatchObject({ runsCreated: 1, launchRequests: 1, sessionsStarted: 1 })
})

it.each(WORK_TARGETS)('starts no worker for a manual run in a $name', async (target) => {
  const host = await openHost()
  await createPipeline(host, target.projectKey)
  expect(await startOneOffByHand(host, target, 'start-1')).toMatchObject({ status: 'started' })
  await runBackgroundWork(host)
  expect(await startOneOffByHand(host, target, 'start-1')).toMatchObject({ status: 'started' })

  const counters = countWork(host, target.projectKey)
  expect(counters).toEqual({
    runsCreated: 1,
    sessionsBoundToRuns: 0,
    sessionsBoundToWorkstreams: 0,
    launchRequests: 0,
    sessionsStarted: 0,
    promptsDelivered: 0
  })
  recordObservation({
    request: 'manual one-off',
    owner: target.name,
    exit: 'none',
    lost: 'none',
    outcome: 'one run, no automated worker',
    counters
  })
})

it('leaves a peer to start its own worker', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_WORKTREE
  await createPipeline(host, projectKey)
  await startOneOffByHand(host, LOCAL_WORKTREE, 'start-1', 'runtime:peer')

  await expect(launchStageWorker(host, projectKey, 'stage-1')).rejects.toThrow(
    'worker_start_refused:peer_unreachable'
  )
  expect(host.boundaries.trace).toContain('quirky.workstreams sessions.launch requested')
  expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 0, sessionsStarted: 0 })
})

// The three tests below hold known gaps still. A fix should change them, not work around them.

it('holds an Issues one-off for a Git project as unconfirmed, with no run', async () => {
  const host = await openHost()
  const { projectKey, name: owner } = LOCAL_WORKTREE
  await createPipeline(host, projectKey)
  const { offerId } = await offerIssueWork(host, projectKey, {
    action: 'worktree_run',
    base: 'main'
  })
  await approveIssueWork(host, offerId)
  await runIssuesJob(host)
  await runBackgroundWork(host)

  expect(await readIssueRun(host, projectKey)).toMatchObject({
    run: { state: 'launching' },
    step: 'reconciling'
  })
  const counters = countWork(host, projectKey)
  expect(counters).toMatchObject({ runsCreated: 0, launchRequests: 0, sessionsStarted: 0 })
  recordObservation({
    request: 'Issues one-off',
    owner,
    exit: 'none',
    lost: 'none',
    outcome: 'held as unconfirmed, no run',
    counters
  })
})

it('loses its database when the Pipelines panel starts a one-off', async () => {
  const host = await openHost()
  const { projectKey, workspaceId } = LOCAL_WORKTREE
  await createPipeline(host, projectKey)
  await expect(
    host.invoke('pipelines', 'panel.action', {
      projectKey,
      action: 'oneOff.start',
      payload: { operationId: 'start-1', workspaceId, pipelineId: PIPELINE, goal: 'Check recovery' }
    })
  ).rejects.toThrow('database is not open')
  expect(countWork(host, projectKey)).toMatchObject({ runsCreated: 0, sessionsStarted: 0 })
})

it('lists one worker twice when its stage launch is repeated', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_FOLDER
  await createPipeline(host, projectKey)
  await startOneOffByHand(host, LOCAL_FOLDER, 'start-1')
  const first = await launchStageWorker(host, projectKey, 'stage-1')
  expect(await launchStageWorker(host, projectKey, 'stage-1')).toEqual(first)

  expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })
  expect(readRuns(host, projectKey)[0]?.stages.work?.sessions).toHaveLength(2)
})
