import { join } from 'node:path'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { LAUNCH_EXITS, type Loss } from './exit-boundaries'
import { recoveryHosts, type PluginRecoveryHost } from './plugin-recovery-host'
import {
  answerOnlyDecision,
  approveIssueWork,
  callWorkstreams,
  gatedOneOff,
  LOCAL_WORKTREE,
  offerIssueWork,
  onlyCard,
  onlyDecision as routeDecision,
  onlyWorkstream as routeWorkstream,
  orchestratorSaved,
  readIssueRun,
  REMOTE_OWNER,
  runBackgroundWork,
  runIssuesJob
} from './plugin-work-routes'
import { recordObservation } from './recovery-observation'
import { countWork, readAnswerCursor, readRuns } from './work-counters'

const openHost = recoveryHosts()
const { projectKey } = LOCAL_WORKTREE
const owner = 'plugin folder'

function createWorkstream(host: PluginRecoveryHost): Promise<unknown> {
  return callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create-1',
    name: 'Direct',
    goal: 'Check recovery',
    launchOrchestrator: true
  })
}

const onlyWorkstream = (host: PluginRecoveryHost) => routeWorkstream(host, projectKey)
const onlyDecision = (host: PluginRecoveryHost) => routeDecision(host, projectKey)
const card = (host: PluginRecoveryHost) => onlyCard(host, projectKey)
const answer = (host: PluginRecoveryHost, optionId: string) =>
  answerOnlyDecision(host, projectKey, optionId)

it('starts one bound orchestrator, and no Pipeline run, for a direct Workstream', async () => {
  const host = await openHost()
  await createWorkstream(host)
  await orchestratorSaved(host, projectKey)
  await createWorkstream(host)
  await runBackgroundWork(host)

  const counters = countWork(host, projectKey)
  expect(counters).toEqual({
    runsCreated: 0,
    sessionsBoundToRuns: 0,
    sessionsBoundToWorkstreams: 1,
    launchRequests: 1,
    sessionsStarted: 1,
    promptsDelivered: 0
  })
  recordObservation({
    request: 'direct Workstream',
    owner,
    exit: 'none',
    lost: 'none',
    outcome: 'one bound orchestrator',
    counters
  })
})

it.each(LAUNCH_EXITS)(
  'starts no second orchestrator after a host exit $point',
  async ({ point, boundary }) => {
    const host = await openHost()
    const exited = host.boundaries.arm(boundary, 'host')
    const created = createWorkstream(host).catch(() => null)
    await exited
    host.restart()
    await created
    await runBackgroundWork(host)
    await createWorkstream(host)
    await runBackgroundWork(host)

    // Nothing records that startup was interrupted, so it still reads as starting.
    expect(onlyWorkstream(host)).toMatchObject({
      status: 'active',
      stopReason: null,
      orchestratorSessionId: null
    })
    const counters = countWork(host, projectKey)
    const started = point === 'after the side effect' || point === 'before acknowledgement' ? 1 : 0
    expect(counters).toMatchObject({
      launchRequests: point === 'before intent' ? 0 : 1,
      sessionsStarted: started,
      sessionsBoundToWorkstreams: 0
    })
    recordObservation({
      request: 'direct Workstream',
      owner,
      exit: point,
      lost: 'host',
      outcome: started
        ? 'one session runs unbound, still reads as starting'
        : 'nothing started, still reads as starting',
      counters
    })
  }
)

/** The owner presses Restart on a Workstream whose first orchestrator runs but was never recorded. */
async function restartUnrecordedOrchestrator(boundary: string) {
  const host = await openHost()
  const lost = host.boundaries.arm(boundary, 'host')
  const creating = createWorkstream(host).catch(() => null)
  await lost
  host.restart()
  await creating
  await runBackgroundWork(host)
  expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })
  const { id, revision } = onlyWorkstream(host)
  const reply = await callWorkstreams(host, projectKey, 'workstreams_restart', {
    id,
    expectedRevision: revision
  })
  return { reply, counters: countWork(host, projectKey) }
}

it('refuses an owner restart while the unrecorded orchestrator is listed by its title', async () => {
  const { reply, counters } = await restartUnrecordedOrchestrator(
    'quirky.workstreams sessions.launch answered'
  )
  expect(JSON.stringify(reply)).toContain('A coordinator is still listed in Agent sessions')
  expect(counters).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })
  recordObservation({
    request: 'Workstream restarted by its owner',
    owner,
    exit: 'before acknowledgement',
    lost: 'host',
    outcome: 'refused, the running session is found by title',
    counters
  })
})

// Holds a known gap still. A fix should change this test, not work around it.
it('starts a second orchestrator on an owner restart when the host exited before titling the first', async () => {
  const { counters } = await restartUnrecordedOrchestrator('agent.launchReplay performed')
  expect(counters).toMatchObject({ sessionsStarted: 2, sessionsBoundToWorkstreams: 1 })
  recordObservation({
    request: 'Workstream restarted by its owner',
    owner,
    exit: 'after the side effect',
    lost: 'host',
    outcome: 'KNOWN GAP: a second session starts beside the untitled first one',
    counters
  })
})

it('stops a direct Workstream whose launch answer is lost, and names the doubt', async () => {
  const host = await openHost()
  const lost = host.boundaries.arm('agent.launchReplay performed', 'reply')
  await createWorkstream(host)
  await lost
  await orchestratorSaved(host, projectKey)
  await runBackgroundWork(host)

  expect(onlyWorkstream(host)).toMatchObject({
    status: 'stopped',
    stopReason: expect.stringContaining('could not be confirmed')
  })
  const counters = countWork(host, projectKey)
  expect(counters).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })
  recordObservation({
    request: 'direct Workstream',
    owner,
    exit: 'after the side effect',
    lost: 'reply',
    outcome: 'stopped, asks to check running sessions',
    counters
  })
})

async function askedWorkstream(): Promise<PluginRecoveryHost> {
  const host = await openHost()
  await createWorkstream(host)
  await orchestratorSaved(host, projectKey)
  await callWorkstreams(host, projectKey, 'workstreams_decision_request', {
    id: onlyWorkstream(host).id,
    question: 'Ship it?',
    operationId: 'ask-1',
    floor: 'irreversible',
    options: [
      { id: 'yes', label: 'Yes' },
      { id: 'no', label: 'No' }
    ]
  })
  return host
}

it('keeps an answer nobody had read across a host exit, and takes no second one', async () => {
  const host = await askedWorkstream()
  const asked = card(host)
  await answer(host, 'yes')
  host.restart()
  await expect(host.answer(asked, 'no')).rejects.toThrow()
  await runBackgroundWork(host)

  expect(card(host)).toBe(asked)
  expect(onlyDecision(host)).toMatchObject({ state: 'settled', answerOptionId: 'yes' })
  expect(host.ledger.pendingOwnerAnswers()).toEqual([])
  const counters = countWork(host, projectKey)
  expect(counters.promptsDelivered).toBe(1)
  recordObservation({
    request: 'owner answer',
    owner,
    exit: 'after acceptance, before consumption',
    lost: 'host',
    outcome: 'answer kept, one prompt delivered, second answer refused',
    counters
  })
})

it.each([
  { point: 'after intent', stage: 'requested', loss: 'host' },
  { point: 'before acknowledgement', stage: 'answered', loss: 'host' },
  { point: 'before acknowledgement', stage: 'answered', loss: 'worker' }
] as const)(
  'settles once after losing the $loss when the acknowledgement is $stage',
  async ({ point, stage, loss }) => {
    const host = await askedWorkstream()
    await answer(host, 'yes')
    host.advance(61_000)
    const lost = host.boundaries.arm(`quirky.workstreams ownerApprovals.acknowledge ${stage}`, loss)
    const interrupted = host.runJob('workstreams').catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    }
    await interrupted
    expect(onlyDecision(host)).toMatchObject({ state: 'settled', answerOptionId: 'yes' })

    await runBackgroundWork(host)
    await runBackgroundWork(host)
    expect(host.ledger.pendingOwnerAnswers()).toEqual([])
    const counters = countWork(host, projectKey)
    expect(counters.promptsDelivered).toBe(1)
    recordObservation({
      request: 'owner answer',
      owner,
      exit: point,
      lost: loss,
      outcome: 'answer delivered until acknowledged, settled once',
      counters
    })
  }
)

const SEND_EXITS: { point: string; boundary: string; loss: Loss }[] = [
  {
    point: 'before intent',
    boundary: 'quirky.workstreams sessions.send requested',
    loss: 'host'
  },
  { point: 'after intent', boundary: 'agent.send requested', loss: 'host' },
  { point: 'after the side effect', boundary: 'agent.send performed', loss: 'host' },
  {
    point: 'before acknowledgement',
    boundary: 'quirky.workstreams sessions.send answered',
    loss: 'host'
  },
  { point: 'after the side effect', boundary: 'agent.send performed', loss: 'reply' },
  {
    point: 'before acknowledgement',
    boundary: 'quirky.workstreams sessions.send answered',
    loss: 'worker'
  }
]

it.each(SEND_EXITS)(
  'delivers a consumed answer once after losing the $loss $point',
  async ({ point, boundary, loss }) => {
    const host = await askedWorkstream()
    await answer(host, 'yes')
    host.advance(61_000)
    const lost = host.boundaries.arm(boundary, loss)
    const interrupted = host.runJob('workstreams').catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    }
    await interrupted
    expect(onlyDecision(host)).toMatchObject({ state: 'settled', answerOptionId: 'yes' })

    await runBackgroundWork(host)
    const counters = countWork(host, projectKey)
    expect(counters.promptsDelivered).toBe(1)
    expect(host.agents.sends[0]?.text).toContain('Choice: Yes')
    recordObservation({
      request: 'owner answer',
      owner,
      exit: point,
      lost: loss,
      outcome: 'answer kept, one prompt delivered',
      counters
    })
  }
)

it.each(['none', 'host'] as const)(
  'moves the run once for a Pipeline gate answer, with %s lost before it is read',
  async (lost) => {
    const host = await openHost()
    await gatedOneOff(host)
    if (lost === 'host') {
      host.restart()
      await runBackgroundWork(host)
    }
    await answer(host, 'approve')
    await runBackgroundWork(host)

    expect(onlyDecision(host)).toMatchObject({ state: 'settled', answerOptionId: 'approve' })
    const [run] = readRuns(host, projectKey)
    expect(run?.status).toBe('completed')
    await runBackgroundWork(host)
    expect(readRuns(host, projectKey)).toEqual([run])
    recordObservation({
      request: 'Pipeline gate answer',
      owner: LOCAL_WORKTREE.name,
      exit: lost === 'host' ? 'before the answer' : 'none',
      lost,
      outcome: 'answer moves the run once',
      counters: countWork(host, projectKey)
    })
  }
)

it.each(['worker', 'host'] as const)(
  'moves the run once when the %s exits after the run is saved and before its cursor is',
  async (loss) => {
    const host = await openHost()
    await gatedOneOff(host)
    const before = readRuns(host, projectKey)[0]
    await answer(host, 'approve')
    host.advance(61_000)
    await host.runJob('workstreams')
    const cursor = readAnswerCursor(host, projectKey)
    // The finished run reports to its scope between the two writes.
    const lost = host.boundaries.arm('quirky.pipelines requests.send scope.report requested', loss)
    const interrupted = host.runJob('pipelines').catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    }
    await interrupted
    const saved = readRuns(host, projectKey)[0]
    expect(saved).toMatchObject({ status: 'completed', revision: (before?.revision ?? 0) + 1 })
    expect(readAnswerCursor(host, projectKey)).toBe(cursor)

    await runBackgroundWork(host)
    expect(readAnswerCursor(host, projectKey)).not.toBe(cursor)
    expect(readRuns(host, projectKey)).toEqual([saved])
    expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 1, sessionsStarted: 1 })
    recordObservation({
      request: 'Pipeline gate answer',
      owner: LOCAL_WORKTREE.name,
      exit: 'after the run is saved, before its cursor',
      lost: loss,
      outcome: 'answer read again, run moved once',
      counters: countWork(host, projectKey)
    })
  }
)

it('starts one Workstream from a saved Issues workflow', async () => {
  const host = await openHost()
  const { offerId } = await offerIssueWork(host, projectKey, { action: 'new_workstream' })
  await approveIssueWork(host, offerId)
  await runIssuesJob(host)
  await orchestratorSaved(host, projectKey)
  await runBackgroundWork(host)

  expect(await readIssueRun(host, projectKey)).toMatchObject({ step: 'active' })
  expect(onlyWorkstream(host)).toMatchObject({
    name: expect.stringContaining('Selection lost after reconnect'),
    status: 'active'
  })
  expect(countWork(host, projectKey)).toMatchObject({
    launchRequests: 1,
    sessionsStarted: 1,
    sessionsBoundToWorkstreams: 1
  })
})

it('adds one task to a Workstream from a saved Issues workflow', async () => {
  const host = await openHost()
  await callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create-1',
    name: 'Test gaps',
    launchOrchestrator: false
  })
  const { offerId } = await offerIssueWork(host, projectKey, {
    action: 'feed_workstream',
    workstream: onlyWorkstream(host).id
  })
  await approveIssueWork(host, offerId)
  await runIssuesJob(host)
  await runBackgroundWork(host)

  expect(await readIssueRun(host, projectKey)).toMatchObject({ step: 'active' })
  expect(onlyWorkstream(host).todos).toEqual([
    expect.objectContaining({
      state: 'open',
      text: expect.stringContaining('Selection lost after reconnect')
    })
  ])
  expect(countWork(host, projectKey)).toMatchObject({ launchRequests: 0, sessionsStarted: 0 })
})

it('answers once a rule is added and once a closed Workstream is reopened', async () => {
  const host = await openHost()
  await callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create-1',
    name: 'Direct',
    goal: 'Check recovery',
    launchOrchestrator: false
  })
  const { id } = onlyWorkstream(host)

  expect(
    await callWorkstreams(host, projectKey, 'workstreams_rule_add', { id, text: 'Keep it small.' })
  ).toMatchObject({ ok: true, value: { rule: { text: 'Keep it small.' } } })
  expect(await callWorkstreams(host, projectKey, 'workstreams_reopen', { id })).toMatchObject({
    ok: false,
    code: 'not_reopenable'
  })

  const preview = z
    .object({ value: z.object({ previewId: z.string() }) })
    .parse(await callWorkstreams(host, projectKey, 'workstreams_close_preview', { id }))
  await callWorkstreams(host, projectKey, 'workstreams_close_commit', {
    id,
    previewId: preview.value.previewId
  })
  expect(await callWorkstreams(host, projectKey, 'workstreams_reopen', { id })).toMatchObject({
    ok: true,
    value: { workstream: { id } }
  })
})

const CLOSING_CHECKOUT = 'service-repo::/work/closing'

/** A paired agent has asked to close a workstream and delete the one checkout it owns. */
async function askedToClose() {
  const host = await openHost()
  await createWorkstream(host)
  await orchestratorSaved(host, projectKey)
  const { worktrees } = host.catalog
  worktrees.push({ id: CLOSING_CHECKOUT, repoId: 'service-repo', projectId: 'service' })
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  const saved = onlyWorkstream(host)
  saved.members.push({
    ...saved.members[0]!,
    memberKey: 'closing',
    kind: 'owned',
    workspaceId: `worktree:${CLOSING_CHECKOUT}`,
    hostId: 'local',
    repoId: 'service-repo',
    label: 'service',
    isFolder: false
  })
  db.updateWorkstreamCas({ ...saved, revision: saved.revision + 1 }, saved.revision)
  db.close()

  const removals: string[] = []
  host.intercepts.set('quirky.workstreams sessions.list', () => ({ sessions: [] }))
  host.intercepts.set('quirky.workstreams workspaces.inspect', () => {
    if (removals.length > 0) {
      throw new Error('scope_denied')
    }
    return {
      exists: true,
      reachable: true,
      kind: 'git',
      branch: 'ws/closing',
      headOid: host.headOid,
      dirty: false,
      dirtyPaths: [],
      unpushedCommits: 2,
      merged: null,
      activeSessions: 0
    }
  })
  host.intercepts.set('quirky.workstreams workspaces.removeWorktree', () => {
    removals.push(CLOSING_CHECKOUT)
    worktrees.splice(
      worktrees.findIndex(({ id }) => id === CLOSING_CHECKOUT),
      1
    )
    return { status: 'removed' }
  })

  const { id } = saved
  const call = (name: string, input: object) =>
    callWorkstreams(host, projectKey, name, { id, ...input }, REMOTE_OWNER.caller)
  const { value } = z
    .object({
      value: z.object({
        previewId: z.string(),
        members: z.array(z.object({ memberKey: z.string(), kind: z.string() }))
      })
    })
    .parse(await call('workstreams_close_preview', {}))
  expect(
    await call('workstreams_close_commit', {
      previewId: value.previewId,
      removeMemberKeys: value.members
        .filter(({ kind }) => kind === 'owned')
        .map(({ memberKey }) => memberKey)
    })
  ).toMatchObject({ ok: true, value: { status: 'waiting_for_owner', closed: false } })
  await runBackgroundWork(host)
  expect(onlyWorkstream(host)).toMatchObject({ status: 'active' })
  expect(removals).toEqual([])
  return { host, removals }
}

it('closes once for a paired agent after the phone approves and the host restarts', async () => {
  const { host, removals } = await askedToClose()
  await host.answer(card(host), 'close', 'phone')
  host.restart()
  await runBackgroundWork(host)

  expect(onlyWorkstream(host)).toMatchObject({ status: 'archived' })
  expect(onlyDecision(host)).toMatchObject({
    answeredBy: 'phone',
    closeRequest: { run: { state: 'closed' } }
  })
  expect(removals).toEqual([CLOSING_CHECKOUT])
  expect([...host.agents.sessions.values()].filter(({ open }) => open)).toEqual([])
  recordObservation({
    request: 'paired agent close',
    owner,
    exit: 'after approval, before the close starts',
    lost: 'host',
    outcome: 'closed once',
    counters: countWork(host, projectKey)
  })
})

it.each(['host', 'worker'] as const)(
  'finishes an approved close once after losing the %s as a checkout is deleted',
  async (loss) => {
    const { host, removals } = await askedToClose()
    await host.answer(card(host), 'close')
    host.advance(61_000)
    const lost = host.boundaries.arm('quirky.workstreams workspaces.removeWorktree answered', loss)
    const interrupted = host.runJob('workstreams').catch(() => null)
    await lost
    if (loss === 'host') {
      host.restart()
    }
    await interrupted
    expect(onlyWorkstream(host)).toMatchObject({ status: 'closing' })

    await runBackgroundWork(host)
    expect(onlyWorkstream(host)).toMatchObject({ status: 'archived' })
    expect(removals).toEqual([CLOSING_CHECKOUT])
    recordObservation({
      request: 'paired agent close',
      owner,
      exit: 'after a checkout is deleted, before it is saved',
      lost: loss,
      outcome: 'closed once, nothing deleted twice',
      counters: countWork(host, projectKey)
    })
  }
)
