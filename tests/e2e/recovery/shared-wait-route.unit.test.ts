import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { PipelineRunStore } from '../../../plugins/pipelines/src/engine/run-store'
import { PipelinesDb } from '../../../plugins/pipelines/src/store/pipelines-db'
import { NeedsYouFeed } from '../../../src/main/needs-you/needs-you-feed'
import type { NeedsYouStreamFrame } from '../../../src/shared/needs-you/needs-you-types'
import { WorkstreamDecisions } from '../../../plugins/workstreams/src/domain/workstream-decisions'
import {
  LIAISON_ROUTING_POLICY,
  type WorkstreamRecord
} from '../../../plugins/workstreams/src/domain/workstream-types'
import { WorkstreamsConsultationProvider } from '../../../plugins/workstreams/src/providers/consultation-provider'
import { WorkstreamsDb } from '../../../plugins/workstreams/src/store/workstreams-db'
import { recoveryHosts } from './plugin-recovery-host'
import {
  advanceStage,
  callWorkstreams,
  createPipeline,
  LOCAL_FOLDER,
  LOCAL_WORKTREE,
  onlyCard,
  onlyDecision,
  onlyRun,
  onlyWorkstream,
  PIPELINE,
  type WorkTarget
} from './plugin-work-routes'
import { writeAnswerCursor } from './work-counters'
import type { PluginRecoveryHost } from './plugin-recovery-host'

const openHost = recoveryHosts()

/** A Pipeline question in a Workstream whose liaison has a session and a standing rule. */
async function askWithLiaison(target: WorkTarget, { attachWorkspace = false } = {}) {
  const { projectKey, workspaceId: workspace, caller } = target
  const host = await openHost()
  await createPipeline(host, projectKey, 'feature')
  await callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create',
    name: 'Shared wait',
    goal: 'Check routing',
    launchOrchestrator: false
  })
  const { id: workstreamId, revision } = onlyWorkstream(host, projectKey)
  if (attachWorkspace) {
    await callWorkstreams(host, projectKey, 'workstreams_member_attach', {
      id: workstreamId,
      expectedRevision: revision,
      workspaceId: workspace,
      hostId: 'local',
      label: 'service',
      isFolder: false
    })
  }
  for (const [action, payload] of [
    ['liaison.toggle', { workstreamId, enabled: true }],
    ['rule.add', { workstreamId, text: 'Prefer the smaller change.' }]
  ] as const) {
    await host.invoke('workstreams', 'panel.action', { projectKey, action, payload })
  }
  await host.invoke(
    'pipelines',
    'tools.dispatch',
    {
      method: 'call',
      projectKey,
      name: 'runs_apply',
      input: { operationId: 'apply', scopeId: workstreamId, pipelineId: PIPELINE }
    },
    caller
  )
  await advanceStage(host, target, onlyRun(host, projectKey).runId, 'discovery')
  return host
}

async function tick(host: Awaited<ReturnType<typeof openHost>>, name: 'workstreams' | 'pipelines') {
  host.advance(61_000)
  if (!(await host.runJob(name))) {
    throw new Error(`The ${name} job was not due`)
  }
}

it.each([
  { target: LOCAL_FOLDER, from: 'desktop' },
  { target: LOCAL_WORKTREE, from: 'phone' }
] as const)(
  'gives a silent liaison’s question to the owner once and moves once: $target.name',
  async ({ target, from }) => {
    const host = await askWithLiaison(target)
    const { projectKey } = target
    expect(onlyDecision(host, projectKey)).toMatchObject({ state: 'awaiting-liaison' })
    await tick(host, 'workstreams')
    expect(host.ledger.snapshot()).toEqual([])

    host.advance(LIAISON_ROUTING_POLICY.batchWindowMs)
    await tick(host, 'workstreams')
    await tick(host, 'workstreams')
    const card = onlyCard(host, projectKey)
    host.restart()
    await tick(host, 'workstreams')

    expect(host.ledger.snapshot()).toMatchObject([{ id: card }])
    expect(onlyWorkstream(host, projectKey).activity).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          summary: expect.stringContaining(LIAISON_ROUTING_POLICY.timedOutNotice)
        })
      ])
    )

    await host.answer(card, 'approve', from)
    await tick(host, 'workstreams')
    await tick(host, 'pipelines')
    await tick(host, 'pipelines')

    expect(onlyRun(host, projectKey)).toMatchObject({
      currentStageId: 'tech-spec',
      stages: { discovery: { decisions: [{ state: 'settled', optionId: 'approve' }] } }
    })
    expect(onlyDecision(host, projectKey)).toMatchObject({ answeredBy: from })
  }
)

/** A Pipeline question whose card is out, in a Workstream with no liaison. */
async function askOwner(target: WorkTarget) {
  const { projectKey, caller } = target
  const host = await openHost()
  await createPipeline(host, projectKey, 'feature')
  await callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create',
    name: 'Shared wait',
    goal: 'Check routing',
    launchOrchestrator: false
  })
  const { id: workstreamId } = onlyWorkstream(host, projectKey)
  await host.invoke(
    'pipelines',
    'tools.dispatch',
    {
      method: 'call',
      projectKey,
      name: 'runs_apply',
      input: { operationId: 'apply', scopeId: workstreamId, pipelineId: PIPELINE }
    },
    caller
  )
  await advanceStage(host, target, onlyRun(host, projectKey).runId, 'discovery')
  return { host, workstreamId, decisionId: onlyDecision(host, projectKey).id }
}

const SETTLE_ROUTES = {
  panel: (
    host: PluginRecoveryHost,
    projectKey: string,
    workstreamId: string,
    decisionId: string,
    optionId: string
  ) =>
    host.invoke('workstreams', 'panel.action', {
      projectKey,
      action: 'decision.answer',
      payload: { workstreamId, decisionId, optionId }
    }),
  tool: (
    host: PluginRecoveryHost,
    projectKey: string,
    workstreamId: string,
    decisionId: string,
    optionId: string
  ) =>
    callWorkstreams(
      host,
      projectKey,
      'workstreams_decision_settle',
      { id: workstreamId, decisionId, optionId },
      { kind: 'desktop', subject: 'owner' }
    )
}

async function expectApprovalApplied(host: PluginRecoveryHost, projectKey: string) {
  await tick(host, 'workstreams')
  await tick(host, 'pipelines')
  await tick(host, 'pipelines')
  expect(onlyRun(host, projectKey)).toMatchObject({
    currentStageId: 'tech-spec',
    stages: { discovery: { decisions: [{ state: 'settled', optionId: 'approve' }] } }
  })
}

it.each([
  { target: LOCAL_FOLDER, route: 'panel' },
  { target: LOCAL_WORKTREE, route: 'tool' }
] as const)(
  'keeps the phone’s accepted answer over a later $route answer: $target.name',
  async ({ target, route }) => {
    const { projectKey } = target
    const { host, workstreamId, decisionId } = await askOwner(target)
    await host.answer(onlyCard(host, projectKey), 'approve', 'phone')

    const late = await SETTLE_ROUTES[route](host, projectKey, workstreamId, decisionId, 'reject')

    expect(late).toMatchObject({ code: 'already_settled' })
    expect(onlyDecision(host, projectKey)).toMatchObject({
      answerOptionId: 'approve',
      answeredBy: 'phone'
    })
    await expectApprovalApplied(host, projectKey)
  }
)

it.each([LOCAL_FOLDER, LOCAL_WORKTREE])(
  'finds the phone’s answer behind more than 100 withdrawn cards: $name',
  async (target) => {
    const { projectKey } = target
    const { host, workstreamId, decisionId } = await askOwner(target)
    const card = onlyCard(host, projectKey)
    const panel = (action: string, payload: Record<string, unknown>) =>
      host.invoke('workstreams', 'panel.action', {
        projectKey,
        action,
        payload: { workstreamId, ...payload }
      })
    // answering here withdraws each card, and the host keeps every withdrawal
    for (let asked = 0; asked < 101; asked += 1) {
      await panel('decision.request', { question: `Other question ${asked}` })
      const other = onlyWorkstream(host, projectKey).decisions.at(-1)!
      await panel('decision.answer', { decisionId: other.id, text: 'Done.' })
    }
    await host.answer(card, 'approve', 'phone')

    await panel('decision.answer', { decisionId, optionId: 'reject' })

    expect(
      onlyWorkstream(host, projectKey).decisions.find((entry) => entry.id === decisionId)
    ).toMatchObject({ answerOptionId: 'approve', answeredBy: 'phone' })
  },
  60_000
)

it('still takes the panel’s answer when the host’s answers can’t be read', async () => {
  const { projectKey } = LOCAL_FOLDER
  const { host, workstreamId, decisionId } = await askOwner(LOCAL_FOLDER)
  host.intercepts.set('quirky.workstreams ownerApprovals.changes', () => {
    throw new Error('unavailable')
  })

  await SETTLE_ROUTES.panel(host, projectKey, workstreamId, decisionId, 'approve')

  expect(onlyDecision(host, projectKey)).toMatchObject({ state: 'settled', answeredBy: 'owner' })
})

const WINNING_ORDERS = [
  ['desktop', 'phone'],
  ['phone', 'desktop']
] as const

it.each(
  [LOCAL_FOLDER, LOCAL_WORKTREE].flatMap((target) =>
    WINNING_ORDERS.map(([winner, loser]) => ({ target, winner, loser }))
  )
)(
  'takes one of two answers to one card, $winner before $loser: $target.name',
  async ({ target, winner, loser }) => {
    const { projectKey } = target
    const { host } = await askOwner(target)
    const card = onlyCard(host, projectKey)

    const [won, lost] = await Promise.allSettled([
      host.answer(card, 'approve', winner),
      host.answer(card, 'reject', loser)
    ])

    const accepted = { by: 'you', surface: winner, reason: 'answered' }
    expect(won).toMatchObject({ status: 'fulfilled', value: { item: { resolution: accepted } } })
    expect(lost).toMatchObject({
      status: 'rejected',
      reason: { data: { item: { id: card, resolution: accepted } } }
    })
    await expectApprovalApplied(host, projectKey)
    expect(onlyDecision(host, projectKey)).toMatchObject({ answeredBy: winner })
  }
)

/** What a client that connects now, or stays connected, is sent. */
function connectClient(host: PluginRecoveryHost): NeedsYouStreamFrame[] {
  const frames: NeedsYouStreamFrame[] = []
  new NeedsYouFeed(host.ledger).subscribe(undefined, (frame) => frames.push(frame))
  return frames
}

const PRIVATE_REASON = 'Only the owner and the plugin may read this.'

it.each(
  [LOCAL_FOLDER, LOCAL_WORKTREE].flatMap((target) =>
    [51, 120].map((others) => ({ target, others }))
  )
)(
  'applies a phone answer queued behind $others others once, across a restart and a replay: $target.name',
  async ({ target, others }) => {
    const { projectKey } = target
    const { host, workstreamId } = await askOwner(target)
    const card = onlyCard(host, projectKey)
    for (let asked = 0; asked < others; asked += 1) {
      await host.invoke('workstreams', 'panel.action', {
        projectKey,
        action: 'decision.request',
        payload: {
          workstreamId,
          question: `Other question ${asked}`,
          options: [
            { id: 'keep', label: 'Keep' },
            { id: 'drop', label: 'Drop' }
          ]
        }
      })
      const other = onlyWorkstream(host, projectKey).decisions.at(-1)!
      await host.answer(host.questionCard(projectKey, other.correlationId ?? other.id), 'approve')
    }
    const before = connectClient(host)
    host.advance(1_000)
    await host.answer(card, 'approve', 'phone', PRIVATE_REASON)
    host.restart()
    const after = connectClient(host)
    expect(host.ledger.get(card)).toMatchObject({ answerDelivery: 'pending' })

    // one run of the job reads two pages of 50
    for (let runs = Math.ceil((others + 1) / 100); runs > 0; runs -= 1) {
      await tick(host, 'workstreams')
    }
    expect(host.ledger.get(card)).toMatchObject({ answerDelivery: 'acknowledged' })
    await tick(host, 'pipelines')
    await tick(host, 'pipelines')
    const moved = onlyRun(host, projectKey)
    expect(moved).toMatchObject({
      currentStageId: 'tech-spec',
      stages: { discovery: { decisions: [{ state: 'settled', optionId: 'approve' }] } }
    })
    const settled = onlyWorkstream(host, projectKey).activity

    writeAnswerCursor(host, projectKey, null)
    host.restart()
    await tick(host, 'workstreams')
    await tick(host, 'pipelines')

    expect(onlyRun(host, projectKey)).toEqual({ ...moved, duplicateSignals: 1 })
    expect(onlyWorkstream(host, projectKey).activity).toEqual(settled)
    expect(host.ledger.get(card)).toMatchObject({ answerDelivery: 'acknowledged' })
    // one alert for each question, and none for an answer, a restart or a replay
    expect(host.alerts).toHaveLength(others + 1)
    expect(host.alerts.filter((alert) => JSON.stringify(alert).includes(card))).toHaveLength(1)
    const sent = JSON.stringify([
      before,
      after,
      connectClient(host),
      host.ledger.recent(Date.now()),
      host.alerts
    ])
    expect(sent).toContain(card)
    expect(sent).not.toContain(PRIVATE_REASON)
  },
  180_000
)

// needs D4: the host does not publish an item when its answer is picked up
it.each([LOCAL_FOLDER, LOCAL_WORKTREE])(
  'D4: tells a connected client that the phone’s answer was picked up: $name',
  async (target) => {
    const { projectKey } = target
    const { host } = await askOwner(target)
    const card = onlyCard(host, projectKey)
    const frames = connectClient(host)
    await host.answer(card, 'approve', 'phone', PRIVATE_REASON)
    expect(frames.at(-1)).toMatchObject({ item: { id: card, answerDelivery: 'pending' } })

    await tick(host, 'workstreams')

    expect(frames.at(-1)).toMatchObject({ item: { id: card, answerDelivery: 'acknowledged' } })
    expect(JSON.stringify(frames)).not.toContain(PRIVATE_REASON)
  }
)

const STATUS_READ = 'quirky.pipelines requests.send scope.decisionStatus'

const STATUS_ROUTES = {
  on: null,
  // what the broker says for an older or unapproved Workstreams
  absent: () => ({ available: false, reason: 'not_enabled' }),
  failing: () => {
    throw new Error('timeout')
  }
}

async function runWait(host: PluginRecoveryHost, { projectKey, caller }: WorkTarget) {
  const { runId } = onlyRun(host, projectKey)
  const detail = await host.invoke('pipelines', 'panel.read', {
    projectKey,
    view: 'run-detail',
    runId
  })
  const read = await host.invoke(
    'pipelines',
    'tools.dispatch',
    { method: 'call', projectKey, name: 'runs_get', input: { runId } },
    caller
  )
  expect(read).toMatchObject({ value: { run: { runId } } })
  expect(detail).toMatchObject({ run: { runId } })
  const { wait } = z.object({ wait: z.unknown() }).parse(detail)
  expect(read).toMatchObject({ value: { wait } })
  return wait
}

it.each(
  [LOCAL_FOLDER, LOCAL_WORKTREE].flatMap((target) =>
    (['on', 'absent', 'failing'] as const).map((status) => ({ target, status }))
  )
)(
  'says who answers next without changing the route, status $status: $target.name',
  async ({ target, status }) => {
    const { projectKey } = target
    const host = await askWithLiaison(target)
    const intercept = STATUS_ROUTES[status]
    if (intercept) {
      host.intercepts.set(STATUS_READ, intercept)
    }
    const asked = onlyDecision(host, projectKey)
    const filed = {
      correlationId: asked.correlationId,
      decisionId: asked.id,
      lifecycleEpoch: 1,
      occurrence: 0,
      stageId: 'discovery'
    }
    expect(await runWait(host, target)).toEqual(
      intercept
        ? null
        : {
            ...filed,
            state: 'awaiting-liaison',
            responder: 'liaison',
            respondBy: asked.requestedAt + LIAISON_ROUTING_POLICY.batchWindowMs,
            delivery: null
          }
    )

    host.advance(LIAISON_ROUTING_POLICY.batchWindowMs)
    // the limit has passed and the job has not run yet
    expect(await runWait(host, target)).toEqual(
      intercept
        ? null
        : {
            ...filed,
            state: 'awaiting-liaison',
            responder: 'owner',
            respondBy: null,
            delivery: null
          }
    )
    await tick(host, 'workstreams')
    expect(await runWait(host, target)).toEqual(
      intercept
        ? null
        : {
            ...filed,
            state: 'waiting-on-you',
            responder: 'owner',
            respondBy: null,
            delivery: 'sent'
          }
    )

    await host.answer(onlyCard(host, projectKey), 'approve')
    await expectApprovalApplied(host, projectKey)
    const moved = onlyRun(host, projectKey)
    expect(await runWait(host, target)).toBeNull()
    writeAnswerCursor(host, projectKey, null)
    await tick(host, 'pipelines')

    expect(onlyRun(host, projectKey)).toEqual({ ...moved, duplicateSignals: 1 })
    expect(onlyDecision(host, projectKey)).toMatchObject({
      id: asked.id,
      answerOptionId: 'approve'
    })
  }
)

function panelAction(
  host: PluginRecoveryHost,
  projectKey: string,
  action: string,
  payload: Record<string, unknown> = {}
) {
  const workstreamId = onlyWorkstream(host, projectKey).id
  return host.invoke('workstreams', 'panel.action', {
    projectKey,
    action,
    payload: { workstreamId, ...payload }
  })
}

async function closeWorkstream(host: PluginRecoveryHost, projectKey: string) {
  const { id } = onlyWorkstream(host, projectKey)
  // the run's lease has to lapse before a close
  host.advance(61 * 60_000)
  const preview = z
    .object({ value: z.object({ previewId: z.string() }) })
    .parse(await callWorkstreams(host, projectKey, 'workstreams_close_preview', { id }))
  await callWorkstreams(host, projectKey, 'workstreams_close_commit', {
    id,
    previewId: preview.value.previewId,
    removeMemberKeys: []
  })
}

it.each([LOCAL_FOLDER, LOCAL_WORKTREE])(
  'asks the owner a liaison question after its workstream is closed and reopened: $name',
  async (target) => {
    const { projectKey } = target
    const host = await askWithLiaison(target)
    await closeWorkstream(host, projectKey)
    await panelAction(host, projectKey, 'workstream.reopen')

    await tick(host, 'workstreams')
    await tick(host, 'workstreams')

    expect(host.ledger.snapshot()).toHaveLength(1)
    await host.answer(onlyCard(host, projectKey), 'approve', 'phone')
    await tick(host, 'workstreams')
    expect(onlyDecision(host, projectKey)).toMatchObject({
      state: 'settled',
      answeredBy: 'phone'
    })
    expect(host.ledger.snapshot()).toEqual([])
  }
)

it('asks the owner a liaison question in a stopped workstream', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await askWithLiaison(LOCAL_FOLDER)
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  const stopped = onlyWorkstream(host, projectKey)
  db.updateWorkstreamCas({ ...stopped, status: 'stopped' }, stopped.revision)
  db.close()

  host.advance(LIAISON_ROUTING_POLICY.batchWindowMs)
  await tick(host, 'workstreams')

  expect(host.ledger.snapshot()).toMatchObject([{ id: onlyCard(host, projectKey) }])
})

it('leaves a question for a domain owner with that owner', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await askWithLiaison(LOCAL_FOLDER)
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  const saved = onlyWorkstream(host, projectKey)
  const decisions = saved.decisions.map((decision) => ({
    ...decision,
    consultation: { domain: 'billing' }
  }))
  db.updateWorkstreamCas({ ...saved, liaisonEnabled: false, decisions }, saved.revision)
  db.close()

  host.advance(LIAISON_ROUTING_POLICY.batchWindowMs)
  await tick(host, 'workstreams')

  expect(onlyWorkstream(host, projectKey).decisions).toMatchObject([{ state: 'awaiting-liaison' }])
  expect(host.ledger.snapshot()).toEqual([])
})

it('records the liaison it started when the job moves a question during the launch', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await askWithLiaison(LOCAL_FOLDER)
  await panelAction(host, projectKey, 'liaison.toggle', { enabled: false })
  const held = host.boundaries.hold('quirky.workstreams sessions.launch answered')
  const toggled = panelAction(host, projectKey, 'liaison.toggle', { enabled: true })
  await held.reached
  await tick(host, 'workstreams')
  held.release()

  expect(await toggled).toMatchObject({ ok: true })
  const saved = onlyWorkstream(host, projectKey)
  expect(saved).toMatchObject({ liaisonEnabled: true, liaisonSessionId: expect.any(String) })
  expect(saved.sessions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ sessionId: saved.liaisonSessionId, stoppedAt: null })
    ])
  )
  expect(saved.decisions).toMatchObject([{ state: 'waiting-on-you' }])
})

it('stops a liaison that started for a workstream closed in the meantime', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await askWithLiaison(LOCAL_FOLDER)
  await panelAction(host, projectKey, 'liaison.toggle', { enabled: false })
  const held = host.boundaries.hold('quirky.workstreams sessions.launch answered')
  const toggled = panelAction(host, projectKey, 'liaison.toggle', { enabled: true })
  await held.reached
  await closeWorkstream(host, projectKey)
  held.release()

  expect(await toggled).toMatchObject({ ok: false, code: 'not_active' })
  expect([...host.agents.sessions.values()].filter((session) => session.open)).toEqual([])
})

/** A Workstream with a coordinator to deliver answers to, and one question on a card. */
async function askCoordinated({ projectKey }: WorkTarget) {
  const host = await openHost()
  await callWorkstreams(host, projectKey, 'workstreams_create', {
    operationId: 'create',
    name: 'Shared wait',
    goal: 'Check routing'
  })
  // creation answers before the coordinator starts
  await vi.waitFor(() =>
    expect(onlyWorkstream(host, projectKey).orchestratorSessionId).not.toBeNull()
  )
  await panelAction(host, projectKey, 'decision.request', {
    question: 'First question',
    options: [{ id: 'approve', label: 'Approve' }]
  })
  return host
}

const SEND = 'quirky.workstreams sessions.send'
const never = () => new Promise<never>(() => {})

it.each([SEND, 'quirky.workstreams ownerApprovals.withdraw'])(
  'saves the panel’s answer while an earlier phone answer is stuck in %s',
  async (stuck) => {
    const { projectKey } = LOCAL_FOLDER
    const host = await askCoordinated(LOCAL_FOLDER)
    const card = onlyCard(host, projectKey)
    await panelAction(host, projectKey, 'decision.request', { question: 'Second question' })
    const second = onlyWorkstream(host, projectKey).decisions[1]!
    await host.answer(card, 'approve', 'phone', 'Go on.')
    host.intercepts.set(stuck, never)

    // the reply itself waits on the stuck delivery
    void panelAction(host, projectKey, 'decision.answer', {
      decisionId: second.id,
      text: 'Panel text'
    }).catch(() => null)

    await vi.waitFor(
      () =>
        expect(onlyWorkstream(host, projectKey).decisions).toMatchObject([
          { state: 'settled', answeredBy: 'phone' },
          { state: 'settled', answerText: 'Panel text' }
        ]),
      { timeout: 15_000, interval: 250 }
    )
  },
  30_000
)

it('still asks a handed-over question when a send to the coordinator never returns', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await askCoordinated(LOCAL_FOLDER)
  host.intercepts.set(SEND, () => {
    throw new Error('unreachable')
  })
  const [owed] = onlyWorkstream(host, projectKey).decisions
  await panelAction(host, projectKey, 'decision.answer', { decisionId: owed!.id, text: 'Yes.' })
  await panelAction(host, projectKey, 'liaison.toggle', { enabled: true })
  await panelAction(host, projectKey, 'rule.add', { text: 'Prefer the smaller change.' })
  await panelAction(host, projectKey, 'decision.request', { question: 'Second question' })
  host.advance(LIAISON_ROUTING_POLICY.batchWindowMs)
  let clock: ReturnType<typeof setTimeout> | undefined
  // the worker's clock is a file, so it has to move as real time does while the send hangs
  host.intercepts.set(SEND, () => {
    const step = () => {
      // slightly ahead of real time, so a late timer never leaves the worker's deadline unspent
      host.advance(300)
      clock = setTimeout(step, 250)
    }
    clock = setTimeout(step, 250)
    return never()
  })

  try {
    await tick(host, 'workstreams')
  } finally {
    clearTimeout(clock)
  }

  expect(host.ledger.snapshot()).toHaveLength(1)
  expect(onlyWorkstream(host, projectKey).decisions[1]).toMatchObject({
    state: 'waiting-on-you',
    approvalId: expect.any(String)
  })
}, 40_000)

/** Changes the saved Workstream in a way no route of this fixture can. */
function editWorkstream(
  host: PluginRecoveryHost,
  projectKey: string,
  edit: (saved: WorkstreamRecord) => void
): void {
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  const saved = onlyWorkstream(host, projectKey)
  const { revision } = saved
  edit(saved)
  db.updateWorkstreamCas({ ...saved, revision: revision + 1 }, revision)
  db.close()
}

const STOP_ANSWERED = 'quirky.workstreams sessions.stop answered'
const openAgents = (host: PluginRecoveryHost) =>
  [...host.agents.sessions.values()].filter((session) => session.open)

it('archives a workstream whose liaison is turned off while the close runs', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await askWithLiaison(LOCAL_FOLDER)
  const offStop = host.boundaries.hold(STOP_ANSWERED)
  const off = panelAction(host, projectKey, 'liaison.toggle', { enabled: false })
  await offStop.reached
  const closeStop = host.boundaries.hold(STOP_ANSWERED)
  const closed = closeWorkstream(host, projectKey)
  await closeStop.reached
  offStop.release()
  expect(await off).toMatchObject({ ok: true })
  closeStop.release()
  await closed

  expect(onlyWorkstream(host, projectKey)).toMatchObject({
    status: 'archived',
    liaisonEnabled: false,
    liaisonSessionId: null
  })
  expect(await panelAction(host, projectKey, 'workstream.reopen')).toMatchObject({ ok: true })
})

it('keeps what was saved while the close ran and still archives', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await askWithLiaison(LOCAL_FOLDER)
  const closeStop = host.boundaries.hold(STOP_ANSWERED)
  const closed = closeWorkstream(host, projectKey)
  await closeStop.reached
  await panelAction(host, projectKey, 'rule.add', { text: 'Added while closing.' })
  closeStop.release()
  await closed

  const saved = onlyWorkstream(host, projectKey)
  expect(saved).toMatchObject({ status: 'archived', liaisonSessionId: null })
  expect(saved.rules).toHaveLength(2)
})

it('leaves the liaison off when it is turned off while starting', async () => {
  const { projectKey } = LOCAL_FOLDER
  const host = await askWithLiaison(LOCAL_FOLDER)
  await panelAction(host, projectKey, 'liaison.toggle', { enabled: false })
  const held = host.boundaries.hold('quirky.workstreams sessions.launch answered')
  const on = panelAction(host, projectKey, 'liaison.toggle', { enabled: true })
  await held.reached
  await panelAction(host, projectKey, 'liaison.toggle', { enabled: false })
  held.release()

  expect(await on).toMatchObject({ ok: true, workstream: { liaisonEnabled: false } })
  expect(onlyWorkstream(host, projectKey)).toMatchObject({
    liaisonEnabled: false,
    liaisonSessionId: null
  })
  expect(openAgents(host)).toEqual([])
})

async function askOwnerOnly(target: WorkTarget) {
  return (await askOwner(target)).host
}

it.each([
  { asked: 'the domain owner', ask: askWithLiaison },
  { asked: 'you', ask: askOwnerOnly }
])(
  'withdraws a consultation waiting on $asked when its workstream is reopened',
  async ({ ask }) => {
    const { projectKey } = LOCAL_FOLDER
    const host = await ask(LOCAL_FOLDER)
    editWorkstream(host, projectKey, (saved) => {
      saved.decisions[0]!.consultation = { domain: 'billing' }
    })
    await closeWorkstream(host, projectKey)
    await panelAction(host, projectKey, 'workstream.reopen')

    await tick(host, 'workstreams')
    await tick(host, 'workstreams')

    expect(onlyDecision(host, projectKey)).toMatchObject({
      state: 'settled',
      answeredBy: 'system'
    })
    expect(host.ledger.snapshot()).toEqual([])
  }
)

it('names a paired desktop’s answer to a consultation as a paired device’s', async () => {
  const { projectKey } = LOCAL_FOLDER
  const { host, decisionId } = await askOwner(LOCAL_FOLDER)
  editWorkstream(host, projectKey, (saved) => {
    Object.assign(saved.decisions[0]!, {
      consultation: { domain: 'billing' },
      state: 'settled',
      answeredBy: 'paired-desktop'
    })
  })
  const db = new WorkstreamsDb(join(host.dataDirectory('workstreams'), 'workstreams.db'))
  const provider = new WorkstreamsConsultationProvider(db, new WorkstreamDecisions(db, {}))

  const read = provider.read(projectKey, onlyDecision(host, projectKey).requestedBy, {
    decisionIds: [decisionId]
  })
  db.close()

  expect(read).toMatchObject({ consultations: [{ settledBy: 'paired-device' }] })
})

function bindCardToCommit(host: PluginRecoveryHost, projectKey: string): void {
  const run = onlyRun(host, projectKey)
  const member = onlyWorkstream(host, projectKey).members.find(({ kind }) => kind === 'attached')
  run.stages.discovery!.decisions[0]!.inputs = { [member!.memberKey]: host.headOid }
  const db = new PipelinesDb(host.dataDirectory('pipelines'))
  const expected = run.revision
  new PipelineRunStore(db).commitRun({ ...run, revision: expected + 1 }, expected)
  db.db.close()
}

it('asks you, not the liaison, again when a commit refused your approval', async () => {
  const { projectKey } = LOCAL_WORKTREE
  const host = await askWithLiaison(LOCAL_WORKTREE, { attachWorkspace: true })
  // an advisory approval card has no commit of its own here, so it is given the one it was asked at
  bindCardToCommit(host, projectKey)
  host.advance(LIAISON_ROUTING_POLICY.batchWindowMs)
  await tick(host, 'workstreams')
  await host.answer(onlyCard(host, projectKey), 'approve', 'phone')
  host.headOid = 'b'.repeat(40)

  await tick(host, 'workstreams')
  await tick(host, 'pipelines')

  const [, replacement] = onlyWorkstream(host, projectKey).decisions
  expect(replacement).toMatchObject({
    state: 'waiting-on-you',
    approvalId: expect.any(String),
    question: expect.stringContaining('your approval was not applied')
  })
  expect(host.ledger.snapshot()).toHaveLength(1)
})

it.each([
  ['pipelines', 'workstreams'],
  ['workstreams', 'pipelines']
] as const)(
  'leaves no card for a run a close stopped, when %s runs first after the reopen',
  async (first, second) => {
    const { projectKey } = LOCAL_FOLDER
    const host = await askWithLiaison(LOCAL_FOLDER)
    await closeWorkstream(host, projectKey)
    await panelAction(host, projectKey, 'workstream.reopen')

    await tick(host, first)
    await tick(host, second)
    await tick(host, 'workstreams')

    expect(onlyRun(host, projectKey)).toMatchObject({ status: 'stopped' })
    expect(onlyDecision(host, projectKey)).toMatchObject({ answeredBy: 'system' })
    expect(host.ledger.snapshot()).toEqual([])
  }
)

async function previewClose(host: PluginRecoveryHost, projectKey: string): Promise<string> {
  // the run's lease has to lapse before a close
  host.advance(61 * 60_000)
  const reply = await panelAction(host, projectKey, 'close.preview')
  return z.object({ preview: z.object({ previewId: z.string() }) }).parse(reply).preview.previewId
}

const COMMIT_ROUTES = {
  panel: (host: PluginRecoveryHost, projectKey: string, previewId: string) =>
    panelAction(host, projectKey, 'close.commit', { previewId }),
  tool: (host: PluginRecoveryHost, projectKey: string, previewId: string) =>
    callWorkstreams(host, projectKey, 'workstreams_close_commit', {
      id: onlyWorkstream(host, projectKey).id,
      previewId,
      removeMemberKeys: []
    })
}

it.each(['panel', 'tool'] as const)(
  'keeps an answer accepted before the %s close, and does not ask again after a reopen',
  async (route) => {
    const { projectKey } = LOCAL_FOLDER
    const { host } = await askOwner(LOCAL_FOLDER)
    const previewId = await previewClose(host, projectKey)
    await host.answer(onlyCard(host, projectKey), 'approve', 'phone')

    // the answer changed the workstream, so this preview is out of date
    expect(await COMMIT_ROUTES[route](host, projectKey, previewId)).toMatchObject({
      code: 'preview_stale'
    })
    await COMMIT_ROUTES[route](host, projectKey, await previewClose(host, projectKey))
    await panelAction(host, projectKey, 'workstream.reopen')
    await tick(host, 'workstreams')

    expect(onlyWorkstream(host, projectKey)).toMatchObject({ status: 'active' })
    expect(onlyDecision(host, projectKey)).toMatchObject({
      state: 'settled',
      answeredBy: 'phone'
    })
    expect(host.ledger.snapshot()).toEqual([])
    expect(host.alerts).toHaveLength(1)
  }
)

/** Closes while a worktree removal fails, which leaves the workstream stopped. */
async function failClose(host: PluginRecoveryHost, projectKey: string): Promise<void> {
  editWorkstream(host, projectKey, (saved) => {
    saved.members.push({
      ...saved.members[0]!,
      memberKey: 'owned',
      workspaceId: 'worktree:service-repo::/work/owned',
      kind: 'owned'
    })
  })
  host.intercepts.set('quirky.workstreams workspaces.inspect', () => ({
    exists: true,
    reachable: true,
    dirty: false,
    unpushedCommits: 0,
    merged: true,
    activeSessions: 0,
    headOid: 'a'.repeat(40)
  }))
  host.intercepts.set('quirky.workstreams workspaces.removeWorktree', () => ({
    status: 'refused',
    reason: 'The worktree is locked.'
  }))
  const previewId = await previewClose(host, projectKey)
  const reply = await panelAction(host, projectKey, 'close.commit', {
    previewId,
    removeMemberKeys: ['owned']
  })
  expect(reply).toMatchObject({ status: 'partial_failure' })
  host.intercepts.delete('quirky.workstreams workspaces.removeWorktree')
}

it.each([
  { waiting: 'the liaison', ask: askWithLiaison },
  { waiting: 'you', ask: askOwnerOnly }
])(
  'holds a question waiting on $waiting after a partly failed close until a restart',
  async ({ ask }) => {
    const { projectKey } = LOCAL_FOLDER
    const host = await ask(LOCAL_FOLDER)
    await failClose(host, projectKey)

    host.advance(LIAISON_ROUTING_POLICY.batchWindowMs)
    await tick(host, 'workstreams')
    expect(host.ledger.snapshot()).toEqual([])
    expect(await runWait(host, LOCAL_FOLDER)).toBeNull()

    expect(
      await panelAction(host, projectKey, 'workstream.restart', {
        expectedRevision: onlyWorkstream(host, projectKey).revision
      })
    ).toMatchObject({ ok: true })
    // the job has not asked again yet
    expect(await runWait(host, LOCAL_FOLDER)).toMatchObject({ responder: 'owner', delivery: null })
    await tick(host, 'workstreams')

    expect(host.ledger.snapshot()).toHaveLength(1)
  }
)
