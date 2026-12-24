import { expect, it } from 'vitest'
import {
  approveIssueWork,
  callWorkstreams,
  createPipeline,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  offerIssueWork,
  readIssueRun,
  runBackgroundWork,
  runIssuesJob,
  startOneOff,
  WORK_TARGETS
} from './plugin-work-routes'
import { recoveryHosts } from './plugin-recovery-host'
import { recordObservation } from './recovery-observation'
import { assertStartedWorkHasOneSession, countWork, readRuns } from './work-counters'

const openHost = recoveryHosts()

it('starts one bound worker for an Issues one-off in a folder', async () => {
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
  const counters = countWork(host, projectKey)
  expect(() => assertStartedWorkHasOneSession('started', counters)).not.toThrow()
  expect(counters).toMatchObject({ runsCreated: 1, launchRequests: 1 })
  recordObservation({
    request: 'Issues one-off',
    owner,
    exit: 'none',
    lost: 'none',
    outcome: 'reported active, one bound session',
    counters
  })
})

it('reports an Issues one-off as active with no session after the launch answer is lost', async () => {
  const host = await openHost()
  const { projectKey, name: owner } = LOCAL_FOLDER
  await createPipeline(host, projectKey)
  const { offerId } = await offerIssueWork(host, projectKey, { action: 'worktree_run' })
  await approveIssueWork(host, offerId)
  const lost = host.boundaries.arm('quirky.workstreams sessions.launch answered', 'reply')
  await runIssuesJob(host)
  await lost
  await runBackgroundWork(host)

  expect(await readIssueRun(host, projectKey)).toMatchObject({ step: 'active' })
  const counters = countWork(host, projectKey)
  expect(() => assertStartedWorkHasOneSession('started', counters)).toThrow(
    'Reported started with 1 run, 0 bound and 1 started sessions'
  )
  recordObservation({
    request: 'Issues one-off',
    owner,
    exit: 'before acknowledgement',
    lost: 'reply',
    outcome: 'reported active, one session runs unbound',
    counters
  })
})

it.each(WORK_TARGETS)('starts nothing for a manual Workstream in a $name', async (target) => {
  const host = await openHost()
  await callWorkstreams(
    host,
    target.projectKey,
    'workstreams_create',
    {
      operationId: 'create-1',
      name: 'Manual',
      goal: 'Check recovery',
      launchOrchestrator: false
    },
    target.caller
  )
  await runBackgroundWork(host)

  const counters = countWork(host, target.projectKey)
  expect(counters).toEqual({
    runsCreated: 0,
    sessionsBoundToRuns: 0,
    sessionsBoundToWorkstreams: 0,
    launchRequests: 0,
    sessionsStarted: 0,
    promptsDelivered: 0
  })
  recordObservation({
    request: 'manual Workstream',
    owner: target.name,
    exit: 'none',
    lost: 'none',
    outcome: 'no automated start',
    counters
  })
})

it('refuses and stops a one-off that a peer would have to run', async () => {
  const host = await openHost()
  const { projectKey } = LOCAL_WORKTREE
  await createPipeline(host, projectKey)
  expect(await startOneOff(host, LOCAL_WORKTREE, 'start-1', 'runtime:peer')).toMatchObject({
    status: 'refused',
    code: 'one_off_stage_agent_refused'
  })
  await runBackgroundWork(host)
  expect(host.boundaries.trace).toContain('quirky.workstreams sessions.launch requested')
  expect(readRuns(host, projectKey)).toMatchObject([{ status: 'stopped' }])
  expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 0, sessionsStarted: 0 })
})

// Holds a known gap still. A fix should change this test, not work around it.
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
