import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createStore, type StateCreator } from 'zustand/vanilla'
import {
  applyAskStreamFrame,
  currentLiveAsksForWorktree,
  EMPTY_ASK_REGISTRY_STATE,
  liveAsksForPane
} from '../../../../../mobile/src/ask/ask-registry-state'
import { readAskStreamFrame } from '../../../../../mobile/src/ask/ask-stream-frame-schema'
import { createOrchestrationCompatibilityEnvelope } from '../../../../cli/runtime/orchestration-compatibility-envelope'
import {
  selectWorkstreamQuestions,
  selectWorkstreamRowSignal
} from '../../../../renderer/src/fork-workstreams/workstream-question-selectors'
import type { WorkstreamSessionState } from '../../../../renderer/src/fork-workstreams/workstream-selectors'
import {
  createAsksSlice,
  selectChatPaneHeadAsks,
  type AsksSlice
} from '../../../../renderer/src/store/slices/fork-ask-question-tool/asks'
import { QUIRKY_AGENT_SESSION_ID_ENV } from '../../../../shared/agent-session-caller-env'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session-record'
import { DECISION_REQUEST_ID_PREFIX } from '../../../../shared/fork-workstreams/workstream-decision-types'
import { workstreamListResult } from '../../../../shared/fork-workstreams/workstream-rpc-contract'
import {
  workstreamQuestionTotal,
  workstreamSessionAsking
} from '../../../../shared/fork-workstreams/workstream-questions'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import { testQuirkySessionId } from '../../../../shared/quirky-session-address-test-fixture'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../../shared/structured-agent-session-projection'
import { createPipelineRunRecord } from '../../../fork-workstreams/pipeline-stage-helpers'
import { bugFixDefinition } from '../../../fork-workstreams/pipeline-test-fixtures'
import { createWorkstreamSupervision } from '../../../fork-workstreams/supervisor-registration'
import { WorkstreamService } from '../../../fork-workstreams/workstream-service'
import { WorkstreamStore } from '../../../fork-workstreams/workstream-store'
import { baseWorkstream, HOME } from '../../../fork-workstreams/workstream-supervisor.test-fixture'
import {
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../../../native-chat/agent-session-wire/structured-agent-session-host-test-data'
import { RpcDispatcher } from '../dispatcher'
import type { RpcDispatchStreamingOptions } from '../dispatcher-stream-options'
import { resultOf } from '../orchestration-session-caller-test-fixture'
import { createAskRpcHarness } from './fork-ask-question-tool/ask-rpc-test-harness'
import { ASK_METHODS } from './fork-ask-question-tool/ask'
import { bindWorkstreamService, WORKSTREAM_METHODS } from './fork-workstreams/workstreams'
import { caller, directory, host, runtime } from './structured-chat-tab-table.test-fixture'

const ORCHESTRATOR = testQuirkySessionId('codex_00000000_0000_4000_8000_000000000001')
const LIAISON = testQuirkySessionId('codex_00000000_0000_4000_8000_000000000002')
const NEXT = testQuirkySessionId('codex_00000000_0000_4000_8000_000000000003')
const WORKER = testQuirkySessionId('codex_00000000_0000_4000_8000_000000000004')
const WS = 'ws_attribution'
const PUBLIC_QUESTION = 'Which inert fixture should we use?'
const PRIVATE_DRAFT = 'Draft stays in the Ask dock'
const phone = {
  pairedDeviceId: 'fixture-phone',
  clientKind: 'mobile',
  connectionId: 'fixture-phone',
  callerScope: { kind: 'mobile' }
} as const
const peer = {
  pairedDeviceId: 'fixture-peer-runtime',
  clientKind: 'runtime',
  callerScope: { kind: 'runtime-paired', grants: [] }
} as const
const cli = { caller: { kind: 'local-cli' } } as const
const noQuestions = { orchestrator: 0, liaison: 0, decisions: 0, escalations: 0 }
const asks = createAskRpcHarness()
let dispatcher: RpcDispatcher

function request(method: string, params: Record<string, unknown>, sessionId?: string) {
  return {
    id: method,
    authToken: 'fixture',
    method,
    params,
    ...createOrchestrationCompatibilityEnvelope(
      sessionId ? { [QUIRKY_AGENT_SESSION_ID_ENV]: sessionId } : {}
    )
  }
}

function register(
  requestId: string,
  sessionId?: string,
  claims: Record<string, unknown> = {},
  transport: RpcDispatchStreamingOptions = cli
) {
  return dispatcher.dispatch(
    request(
      'ask.register',
      {
        requestId,
        cwd: directory,
        spec: { questions: [{ id: 'q', type: 'text', question: PUBLIC_QUESTION }] },
        ...claims
      },
      sessionId
    ),
    transport
  )
}

function askIdOf(reply: unknown): string {
  const { askId } = resultOf(reply)
  if (typeof askId !== 'string') {
    throw new Error(`expected a registered ask, got ${JSON.stringify(reply)}`)
  }
  return askId
}

async function attach(sessionId: string, location: AgentSessionExecutionLocation) {
  const result = await host.attach(
    caller,
    hostTestAttachParams(null, {
      envelope: {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      location,
      accountHome: { variable: 'CODEX_HOME', path: directory }
    })
  )
  expect(result).toMatchObject({ ok: true })
}

function record(): Workstream {
  const base = baseWorkstream()
  return {
    ...base,
    id: WS,
    settings: { ...base.settings, liaisonEnabled: true },
    home: { ...base.home, folderPath: directory },
    orchestrator: { ...base.orchestrator, agent: 'codex', agentSessionId: ORCHESTRATOR },
    liaison: { ...base.orchestrator, agent: 'codex', agentSessionId: LIAISON, runId: 'run_liaison' }
  }
}

async function bindRecords(...records: Workstream[]): Promise<WorkstreamService> {
  const workstreams = new WorkstreamStore(join(directory, 'attribution-workstreams'))
  for (const entry of records) {
    await workstreams.save(entry)
  }
  const unused = () => {
    throw new Error('read-only Workstreams projection fixture')
  }
  const service = new WorkstreamService({
    store: workstreams,
    ports: {
      workspaceDir: unused,
      branchPrefix: unused,
      fetchTracker: unused,
      ensureProjectGroup: unused,
      createFolderWorkspace: unused,
      removeFolderWorkspace: unused,
      mintOrchestratorSessionId: unused,
      createRun: unused,
      launchOrchestrator: unused,
      stopOrchestrator: unused,
      removeMember: unused,
      memberExists: unused,
      repoIdentity: unused,
      sessionWorkspace: unused,
      attachDestination: unused,
      readMemberEvidence: unused,
      liveWorkerCount: () => 0,
      rollup: createWorkstreamSupervision(runtime).rollup
    }
  })
  bindWorkstreamService(runtime, service)
  return service
}

async function phoneList() {
  const result = resultOf(await dispatcher.dispatch(request('workstream.list', {}), phone))
  const payload = JSON.stringify(result)
  expect(payload).not.toContain(PUBLIC_QUESTION)
  expect(payload).not.toContain(PRIVATE_DRAFT)
  return workstreamListResult.parse(result).workstreams
}

async function phoneStream() {
  let state = EMPTY_ASK_REGISTRY_STATE
  const ready = Promise.withResolvers<void>()
  const pending = dispatcher.dispatchStreaming(
    request('ask.subscribe', {}),
    (raw) => {
      try {
        const frame = readAskStreamFrame(resultOf(JSON.parse(raw)))
        if (frame) {
          state = applyAskStreamFrame(state, frame)
          if (frame.type === 'watermark') {
            ready.resolve()
          }
        }
      } catch (error) {
        ready.reject(error)
      }
    },
    phone
  )
  await Promise.race([
    ready.promise,
    pending.then(() => {
      throw new Error('phone Ask stream ended before the snapshot watermark')
    })
  ])
  return {
    read: () => state,
    stop: async () => {
      runtime.cleanupSubscriptionsForConnection(phone.connectionId)
      await pending
    }
  }
}

async function desktopProjection(workstream: Workstream) {
  // SAFETY: this slice only reads and writes its own fields, as in the Ask renderer tests.
  const desktop = createStore<AsksSlice>()(createAsksSlice as unknown as StateCreator<AsksSlice>)
  vi.stubGlobal('window', {
    api: {
      runtime: {
        call: ({ method }: { method: string }) =>
          dispatcher.dispatch(request(method, {}), { caller: { kind: 'desktop' } })
      }
    }
  })
  await desktop.getState().hydrateAsks()
  const state: WorkstreamSessionState = {
    ...desktop.getState(),
    workstreamsById: { [workstream.id]: workstream },
    tabsByWorktree: {},
    agentStatusByPaneKey: {},
    retainedAgentsByPaneKey: {},
    migrationUnsupportedByPtyId: {},
    runtimeAgentOrchestrationByPaneKey: {},
    terminalLayoutsByTabId: {},
    ptyIdsByTabId: {},
    runtimePaneTitlesByTabId: {},
    acknowledgedAgentsByPaneKey: {},
    agentStatusEpoch: 1
  }
  return {
    row: selectWorkstreamRowSignal(state, workstream),
    tabs: workstreamSessionAsking(selectWorkstreamQuestions(state, workstream.id)),
    global: state.globalAsks,
    chat: selectChatPaneHeadAsks(state)
  }
}

beforeEach(() => {
  const fixture = asks.setup()
  runtime.setOrchestrationDb(fixture.orchestrationDb)
  vi.spyOn(runtime, 'getAskServices').mockReturnValue(fixture.runtime.getAskServices())
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  host.deps.resolveWorkspacePath = async () => directory
  fixture.roster.recordConnectionCapabilities(phone.connectionId, [
    'ask.surface.v1',
    'ask.worktree-surface.v1'
  ])
  dispatcher = new RpcDispatcher({ runtime, methods: [...ASK_METHODS, ...WORKSTREAM_METHODS] })
})

afterEach(() => {
  runtime.cleanupSubscriptionsForConnection(phone.connectionId)
  vi.unstubAllGlobals()
  asks.cleanup()
})

it('attributes normal native CLI asks to the exact workstream role on desktop and phone without moving the card', async () => {
  const service = await bindRecords(record())
  const location = { ...HOST_TEST_LOCATION, workspaceKind: 'folder', workspaceId: HOME } as const
  await attach(ORCHESTRATOR, location)
  await attach(LIAISON, location)
  const stream = await phoneStream()
  const orchAsk = askIdOf(await register('orch-ask', ORCHESTRATOR))
  const liaAsk = askIdOf(await register('lia-ask', LIAISON))
  expect(
    resultOf(
      await dispatcher.dispatch(
        request('ask.updatePartial', { askId: liaAsk, partial: { q: { draft: PRIVATE_DRAFT } } }),
        phone
      )
    )
  ).toEqual({ ok: true })

  const { registry } = runtime.getAskServices()
  expect(registry.sourceSessionIdFor(orchAsk)).toBe(ORCHESTRATOR)
  expect(registry.sourceSessionIdFor(liaAsk)).toBe(LIAISON)
  const desktop = await desktopProjection(service.get(WS).workstream)
  expect(desktop).toMatchObject({
    row: { kind: 'needs-you', count: 2 },
    tabs: { liaison: true, orchestrator: true },
    chat: []
  })
  const expected = [
    { askId: orchAsk, paneKey: null, worktreeId: HOME, callerSessionId: ORCHESTRATOR },
    { askId: liaAsk, paneKey: null, worktreeId: HOME, callerSessionId: LIAISON }
  ]
  expect(desktop.global).toMatchObject(expected)
  expect(currentLiveAsksForWorktree(stream.read(), HOME)).toMatchObject(expected)
  expect(currentLiveAsksForWorktree(stream.read(), HOME)[1]?.partial).toEqual({
    q: { draft: PRIVATE_DRAFT }
  })
  expect(currentLiveAsksForWorktree(stream.read(), 'folder:foreign')).toEqual([])
  for (const sessionId of [ORCHESTRATOR, LIAISON]) {
    expect(
      liveAsksForPane(
        stream.read(),
        structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
      )
    ).toEqual([])
  }
  const [entry] = await phoneList()
  expect(entry?.rollup.questions).toEqual({ ...noQuestions, orchestrator: 1, liaison: 1 })

  await attach(NEXT, location)
  await service.updateOrchestrator(WS, { agentSessionId: NEXT })
  expect(askIdOf(await register('orch-ask', NEXT))).toBe(orchAsk)
  const replaced = await desktopProjection(service.get(WS).workstream)
  expect(replaced).toMatchObject({
    row: { kind: 'needs-you', count: 1 },
    tabs: { liaison: true, orchestrator: false },
    global: expected,
    chat: []
  })
  const [phoneEntry] = await phoneList()
  expect(phoneEntry?.orchestrator.agentSessionId).toBe(NEXT)
  const questions = phoneEntry?.rollup.questions ?? noQuestions
  expect(workstreamSessionAsking(questions)).toEqual({ liaison: true, orchestrator: false })
  expect(workstreamQuestionTotal(phoneEntry?.rollup.needsYou ?? 0, questions)).toBe(1)
  expect(currentLiveAsksForWorktree(stream.read(), HOME)).toMatchObject(expected)

  const answer = { askId: liaAsk, answers: { q: { value: 'The inert folder', source: 'input' } } }
  expect(resultOf(await dispatcher.dispatch(request('ask.answer', answer), phone))).toEqual({
    committed: true
  })
  expect(
    resultOf(
      await dispatcher.dispatch(request('ask.wait', { askId: liaAsk, chunkMs: 0 }, LIAISON), cli)
    )
  ).toMatchObject({ askId: liaAsk, status: 'answered', answers: answer.answers })
  expect(currentLiveAsksForWorktree(stream.read(), HOME)).toMatchObject([expected[0]])
  expect((await phoneList())[0]?.rollup.questions).toEqual(noQuestions)
  await stream.stop()
})

it('ignores foreign ownership, stale stage and host claims, and supplied caller fields without gaining authority', async () => {
  const primary = record()
  const foreign = { ...primary, id: 'ws_foreign', ownerHostId: 'runtime:peer' }
  const otherHome = {
    ...primary,
    id: 'ws_otherHome',
    home: { ...primary.home, workspaceKey: 'folder:other' as const }
  }
  const pipeline = createPipelineRunRecord({
    runId: 'pipeline-round-test',
    definition: bugFixDefinition(),
    startStageId: 'review',
    oldRun: null,
    at: primary.createdAt,
    isSwitch: false
  })
  const round = pipeline.stages.review!
  round.round = 2
  round.status = 'in-round'
  round.sessions.push({
    sessionId: WORKER,
    role: 'check',
    memberKey: 'worktree:wt-ui',
    hostId: 'local',
    surface: 'chat',
    agent: 'codex',
    model: null,
    family: null,
    castReason: 'fixture',
    round: 1,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: primary.createdAt,
    endedAt: null
  })
  primary.pipelineRun = pipeline
  await bindRecords(primary, foreign, otherHome)
  await attach(ORCHESTRATOR, { ...HOST_TEST_LOCATION, workspaceKind: 'folder', workspaceId: HOME })
  await attach(WORKER, { ...HOST_TEST_LOCATION, workspaceId: 'wt-ui' })
  const claims = {
    callerSessionId: ORCHESTRATOR,
    sourceSessionId: ORCHESTRATOR,
    workspaceId: HOME,
    workstreamId: WS,
    round: 2
  }
  const valid = askIdOf(await register('real', ORCHESTRATOR))
  const stale = askIdOf(await register('old-round', WORKER, claims))
  for (const [id, sessionId, transport] of [
    ['from-paired-host', ORCHESTRATOR, peer],
    ['unrecognized-session', NEXT, cli],
    ['only-params', undefined, cli]
  ] as const) {
    expect(resultOf(await register(id, sessionId, claims, transport))).toMatchObject({
      status: 'unavailable'
    })
  }
  const stream = await phoneStream()
  expect(currentLiveAsksForWorktree(stream.read(), HOME)).toMatchObject([
    { askId: valid, callerSessionId: ORCHESTRATOR }
  ])
  expect(currentLiveAsksForWorktree(stream.read(), 'wt-ui')).toMatchObject([
    { askId: stale, callerSessionId: WORKER }
  ])
  const byId = new Map((await phoneList()).map((entry) => [entry.id, entry.rollup.questions]))
  expect(byId.get(WS)).toEqual({ ...noQuestions, orchestrator: 1 })
  expect(byId.get(foreign.id)).toEqual(noQuestions)
  expect(byId.get(otherHome.id)).toEqual(noQuestions)
  for (const entry of [foreign, otherHome]) {
    expect((await desktopProjection(entry)).tabs).toEqual({ liaison: false, orchestrator: false })
  }

  const { registry, db } = runtime.getAskServices()
  const { askId: protectedId } = await registry.register(
    { questions: [{ id: 'q', type: 'text', question: 'A protected decision' }] },
    { paneKey: null, worktreeId: HOME },
    { requestId: `${DECISION_REQUEST_ID_PREFIX}:${WS}:decision-control` }
  )
  const attempt = await dispatcher.dispatch(
    request(
      'ask.answer',
      {
        askId: protectedId,
        callerSessionId: ORCHESTRATOR,
        answers: { q: { value: 'bypass', source: 'input' } }
      },
      ORCHESTRATOR
    ),
    cli
  )
  expect(attempt).toMatchObject({ ok: false, error: { code: 'unauthorized' } })
  expect(db.getAsk(protectedId)?.status).toBe('registered')
  await stream.stop()
})
