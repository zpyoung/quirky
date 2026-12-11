import '../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationCompatibilityEnvelope } from '../../cli/runtime/orchestration-compatibility-envelope'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../shared/agent-session-caller-env'
import { DEFAULT_STAGE_LIMITS } from '../../shared/fork-workstreams/workstream-pipeline-schema'
import { getDefaultNotificationSettings } from '../../shared/notification-settings-defaults'
import { testQuirkySessionId } from '../../shared/quirky-session-address-test-fixture'
import { structuredAgentSessionTabId } from '../../shared/structured-agent-session-projection'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from '../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import {
  createNotificationDeliveryService,
  type NotificationDeliveryDependencies
} from '../notifications/notification-delivery-service'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { resultOf } from '../runtime/rpc/orchestration-session-caller-test-fixture'
import { ASK_METHODS } from '../runtime/rpc/methods/fork-ask-question-tool/ask'
import { createAskRpcHarness } from '../runtime/rpc/methods/fork-ask-question-tool/ask-rpc-test-harness'
import { ORCHESTRATOR_REWAKE_MS, PipelineMonitor } from './pipeline-monitor'
import { pipelineOrchestratorNoticePorts } from './pipeline-orchestrator-question'
import { createPipelineRunRecord } from './pipeline-stage-helpers'
import { bugFixDefinition, makeStage, MEMBER_API } from './pipeline-test-fixtures'
import {
  createWorkstreamSupervision,
  type WorkstreamSupervisionStarted
} from './supervisor-registration'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'
import { baseWorkstream, HOME, MINUTE } from './workstream-supervisor.test-fixture'

vi.mock('electron', () => ({ app: { on: () => {} } }))

const SESSION = testQuirkySessionId(HOST_TEST_SESSION)
const OTHER = testQuirkySessionId('ffffff00-1111-4111-8111-001122334455')
const KIND = 'stage-session-no-progress'
const WORKER = 'stage-worker'
const STAGE = 'fix'
const SUBJECT = `${STAGE}:0:${WORKER}`
const asks = createAskRpcHarness()
let rig: QueuedMessageTestRig | undefined
let started: WorkstreamSupervisionStarted | undefined

afterEach(async () => {
  started?.supervisor.stop()
  started = undefined
  setStructuredAgentSessionHost(null)
  vi.useRealTimers()
  await rig?.dispose()
  rig = undefined
  asks.cleanup()
  vi.restoreAllMocks()
})

async function setup() {
  rig = await createQueuedMessageTestRig({
    restartable: true,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: HOME,
      workspaceKind: 'folder'
    }
  })
  const { host, root } = rig
  setStructuredAgentSessionHost(host)
  await rig.workingSend()
  expect(await host.isWorking(SESSION)).toBe(true)
  const activityAt = host.readJournalActivityAt(SESSION)
  if (!activityAt) {
    throw new Error('The held owner turn did not write journal activity')
  }

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let now = activityAt - ORCHESTRATOR_REWAKE_MS - MINUTE
  const { orchestrationDb: db, registry, roster, runtime } = asks.setup()
  roster.recordConnectionCapabilities('inert-owner', ['ask.surface.v1', 'ask.worktree-surface.v1'])
  host.deps.resolveWorkspacePath = async () => root
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime, 'openAgentSessionRecordStore').mockResolvedValue(host.deps.store)
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  const base = { ...baseWorkstream(), id: 'ws_agendafixture' }
  const run = db.createRun({
    objective: 'Own the inert stage',
    workstreamId: base.id,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorQuirkySessionId: SESSION
  })
  const stage = makeStage({
    id: STAGE,
    name: 'Fix fixture',
    limits: { ...DEFAULT_STAGE_LIMITS, noProgressMinutes: 1 }
  })
  const at = new Date(now).toISOString()
  const pipeline = createPipelineRunRecord({
    runId: 'pi_fixture',
    definition: bugFixDefinition({ stages: [stage] }),
    startStageId: stage.id,
    oldRun: null,
    at,
    isSwitch: false
  })
  const state = pipeline.stages[stage.id]!
  state.status = 'open'
  state.openedAt = at
  state.sessions.push({
    sessionId: WORKER,
    role: 'work',
    memberKey: MEMBER_API,
    hostId: 'local',
    surface: 'terminal',
    agent: 'claude',
    model: 'inert',
    family: 'claude',
    castReason: 'default',
    round: null,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: at,
    endedAt: null
  })
  const store = new WorkstreamStore(join(root, 'workstreams'))
  await store.save({
    ...base,
    runId: run.id,
    home: { ...base.home, folderPath: root },
    orchestrator: { ...base.orchestrator, agent: 'codex', agentSessionId: SESSION },
    pipelineRun: pipeline
  })
  const unavailable = () => {
    throw new Error('No live workspace or worker is available')
  }
  const ports: WorkstreamPorts = {
    workspaceDir: () => root,
    branchPrefix: unavailable,
    fetchTracker: unavailable,
    ensureProjectGroup: unavailable,
    createFolderWorkspace: unavailable,
    removeFolderWorkspace: unavailable,
    mintOrchestratorSessionId: unavailable,
    createRun: unavailable,
    launchOrchestrator: unavailable,
    stopOrchestrator: unavailable,
    removeMember: unavailable,
    memberExists: async () => true,
    repoIdentity: unavailable,
    sessionWorkspace: async () => ({ hostId: 'local', workspaceKey: HOME }),
    attachDestination: unavailable,
    readMemberEvidence: unavailable,
    liveWorkerCount: () => 0
  }
  const service = new WorkstreamService({ store, ports })
  const ready = Promise.withResolvers<void>()
  const supervision = createWorkstreamSupervision(runtime).start({
    service,
    ports,
    resumeOrchestrator: unavailable,
    onDecisionsReady: ready.resolve
  })
  started = supervision
  await ready.promise

  const native = vi.fn<NotificationDeliveryDependencies['deliverNative']>(() => ({
    delivered: true
  }))
  const paired =
    vi.fn<NonNullable<NotificationDeliveryDependencies['dispatchMobileNotification']>>()
  createNotificationDeliveryService({
    readNotificationSettings: getDefaultNotificationSettings,
    findActiveWindow: () => null,
    isWindowVisible: () => false,
    isNotificationSupported: () => true,
    dispatchMobileNotification: paired,
    readAuthorizationStatus: async () => 'authorized',
    recordDeliveryOutcome: vi.fn(),
    deliverNative: native,
    platform: 'darwin',
    now: () => now
  })
  const dismiss = vi.spyOn(runtime, 'dismissMobileNotification').mockImplementation(() => {})
  const fence = vi.fn(supervision.fenceOrchestratorMailbox)
  const monitor = new PipelineMonitor({
    workstreams: {
      get: (id) => service.get(id),
      mutate: (id, change) => service.mutate(id, change),
      activeIds: async () => [base.id]
    },
    decisions: supervision.decisions,
    signal: (id, signal, target) => supervision.supervisor.signal(id, signal, target),
    observeSession: () => ({ alive: true, status: 'idle' }),
    resolveLocalWorkspace: () => ({
      kind: 'git',
      path: root,
      branch: 'fixture',
      repoId: 'fixture'
    }),
    readTreeFingerprint: async () => 'unchanged',
    cancelTurn: unavailable,
    stopTerminalTurn: unavailable,
    readStageAgenda: supervision.readStageAgenda,
    isOrchestratorWorking: () => host.isWorking(SESSION),
    ...pipelineOrchestratorNoticePorts(runtime),
    fenceOrchestratorMailbox: fence,
    dismissOrchestratorUnresponsiveNotice: (id) =>
      supervision.dismissNotification(`workstream-unresponsive-${id}`),
    now: () => now
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: [...ASK_METHODS] })
  const askRpc = (method: string, params: Record<string, unknown>, fromOwnerChat = true) =>
    dispatcher.dispatch(
      {
        id: method,
        authToken: 'inert',
        method,
        params,
        ...(fromOwnerChat
          ? createOrchestrationCompatibilityEnvelope({ [QUIRKY_AGENT_SESSION_ID_ENV]: SESSION })
          : {})
      },
      { caller: { kind: fromOwnerChat ? 'local-cli' : 'desktop' } }
    )
  function ageRow(id: string) {
    // SQLite's wall clock is external to the deterministic host/monitor clock in this fixture.
    db.db
      .prepare('UPDATE messages SET created_at = ? WHERE id = ?')
      .run(new Date(now).toISOString(), id)
  }
  const runAddress = `run:${run.id}`
  async function tick(ms = 0) {
    now += ms
    await monitor.tick()
  }
  async function emitRealNoProgress() {
    await tick()
    await tick(MINUTE)
    const [row] = db.getUnreadRunMailbox(run.id)
    expect(row).toMatchObject({
      from_handle: `workstream:${base.id}`,
      to_handle: runAddress,
      priority: 'high',
      type: 'workstream_signal',
      subject: `Workstream signal: ${KIND}`,
      read: 0,
      payload: JSON.stringify({
        kind: KIND,
        subject: SUBJECT,
        summary: `${WORKER} in Fix fixture made no file changes for 1m`
      })
    })
    if (!row) {
      throw new Error('The real monitor emitted no stage signal')
    }
    ageRow(row.id)
    return row
  }

  return {
    at,
    base,
    db,
    dismiss,
    fence,
    native,
    paired,
    registry,
    root,
    run,
    runAddress,
    service,
    tick,
    ageRow,
    askRpc,
    emitRealNoProgress
  }
}

it('surfaces unread high stage no-progress to the current owner without fabricating an Ask or changing delivery', async () => {
  const h = await setup()
  const row = await h.emitRealNoProgress()
  const batch = h.db.getOrCreateRunDelivery({
    runId: h.run.id,
    consumerGeneration: h.run.consumer_generation
  })
  expect(batch?.messages.map((message) => message.id)).toEqual([row.id])

  await h.tick(ORCHESTRATOR_REWAKE_MS)
  expect(h.native).not.toHaveBeenCalled() // The actual owner journal is still recent.
  await h.tick(ORCHESTRATOR_REWAKE_MS)
  await h.tick()
  expect(h.native).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      source: 'workstream-milestone',
      surface: 'agent-session',
      attentionKey: `workstream-no-progress:${row.id}:${SESSION}`,
      worktreeId: HOME,
      workstreamId: h.base.id,
      paneKey: expect.stringContaining(`${structuredAgentSessionTabId(SESSION)}:`)
    }),
    expect.objectContaining({
      title: expect.stringContaining('stage reported no progress'),
      body: expect.stringContaining('signal is still unread')
    }),
    getDefaultNotificationSettings()
  )
  expect(h.paired).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ source: 'plugin', workstreamId: h.base.id, worktreeId: HOME })
  )
  expect(h.native.mock.calls[0]?.[0]).not.toHaveProperty('holdKey')
  expect(h.paired.mock.calls[0]?.[0]).not.toHaveProperty('needsYouItemId')
  expect(h.fence).not.toHaveBeenCalled()
  expect(h.registry.listOpen()).toEqual([])
  expect(h.service.get(h.base.id).workstream.pipelineRun).toMatchObject({
    rewakeSentAt: null,
    orchestratorUnresponsiveSince: null
  })
  expect(h.db.getMessageById(row.id)?.read).toBe(0)
  expect(
    h.db.getOrCreateRunDelivery({ runId: h.run.id, consumerGeneration: h.run.consumer_generation })
      ?.delivery.id
  ).toBe(batch?.delivery.id)

  h.db.acknowledgeRunDelivery({
    runId: h.run.id,
    consumerGeneration: h.run.consumer_generation,
    deliveryId: batch!.delivery.id
  })
  await h.tick()
  expect(h.dismiss).toHaveBeenCalledWith(`workstream-unresponsive-${h.base.id}`)
  expect(h.db.getMessageById(row.id)?.read).toBe(1)
  expect(h.native).toHaveBeenCalledTimes(1)
})

it('keeps the configured Ask single and refuses wrong or retired no-progress mail', async () => {
  const h = await setup()
  const row = await h.emitRealNoProgress()
  const request = {
    requestId: 'real-configured-ask',
    cwd: h.root,
    spec: { questions: [{ id: 'q', type: 'text', question: 'Choose an inert option' }] }
  }
  const { askId } = resultOf(await h.askRpc('ask.register', request))
  expect(typeof askId).toBe('string')
  expect(resultOf(await h.askRpc('ask.register', request)).askId).toBe(askId)
  expect(h.registry.listOpen()).toMatchObject([{ askId, callerSessionId: SESSION }])
  await h.tick(2 * ORCHESTRATOR_REWAKE_MS)
  expect(
    h.native.mock.calls.filter(([notice]) => notice.source === 'workstream-milestone')
  ).toEqual([])

  h.db.bindRun({
    runId: h.run.id,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorQuirkySessionId: OTHER
  })
  const answers = { q: { value: 'exact owner answer', source: 'input' } }
  expect(resultOf(await h.askRpc('ask.answer', { askId, answers }, false))).toEqual({
    committed: true
  })
  expect(resultOf(await h.askRpc('ask.wait', { askId, chunkMs: 0 }))).toMatchObject({
    askId,
    status: 'answered',
    answers
  })
  await h.tick()
  expect(
    h.native.mock.calls.filter(([notice]) => notice.source === 'workstream-milestone')
  ).toEqual([])
  expect(h.db.getMessageById(row.id)?.read).toBe(0)

  h.db.bindRun({
    runId: h.run.id,
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorQuirkySessionId: SESSION
  })
  await h.service.mutate(h.base.id, (draft) => {
    const sessions = draft.pipelineRun!.stages[STAGE]!.sessions
    sessions[0]!.endedAt = h.at
    sessions.push({ ...sessions[0]!, sessionId: 'replacement', role: 'check', endedAt: null })
  })
  for (const patch of [
    { from: 'workstream:foreign', priority: 'high', subject: `${STAGE}:0:replacement` },
    { from: `workstream:${h.base.id}`, priority: 'normal', subject: `${STAGE}:0:replacement` },
    { from: `workstream:${h.base.id}`, priority: 'high', subject: `${STAGE}:1:replacement` }
  ] as const) {
    const wrong = h.db.insertMessage({
      from: patch.from,
      to: h.runAddress,
      type: 'workstream_signal',
      priority: patch.priority,
      runId: h.run.id,
      subject: KIND,
      payload: JSON.stringify({ kind: KIND, subject: patch.subject })
    })
    h.ageRow(wrong.id)
  }
  await h.tick()
  await h.tick(ORCHESTRATOR_REWAKE_MS)
  expect(
    h.native.mock.calls.filter(([notice]) => notice.source === 'workstream-milestone')
  ).toEqual([])
  expect(h.fence).not.toHaveBeenCalled()
  expect(h.registry.listOpen()).toEqual([])
})
