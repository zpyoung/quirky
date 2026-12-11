import '../runtime/rpc/unused-default-rpc-methods.test-fixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentSessionMutationEnvelope } from '../../shared/agent-session-wire'
import { createAskRpcHarness } from '../runtime/rpc/methods/fork-ask-question-tool/ask-rpc-test-harness'
import { bindWorkstreamService } from '../runtime/rpc/methods/fork-workstreams/workstreams'
import {
  ADDRESS_Y,
  createSessionCallerHarness,
  orchestrationRequest,
  resultOf,
  SESSION_X,
  SESSION_Y,
  sessionRecord,
  type SessionCallerHarness
} from '../runtime/rpc/orchestration-session-caller-test-fixture'
import {
  getWorkstreamWorkerHooks,
  setWorkstreamWorkerHooks
} from '../runtime/orchestration/workstream-worker-hooks'
import type { DispatchContextRow } from '../runtime/orchestration/types'
import { releaseStructuredWorkerSession } from '../runtime/rpc/methods/orchestration-structured-worker-session'
import { workspaceKeyForSession } from './pipeline-registration-ports'
import { createWorkstreamSupervision } from './supervisor-registration'
import { WorkstreamService, type WorkstreamPorts } from './workstream-service'
import { WorkstreamStore } from './workstream-store'
import { WORKER_EXIT_GRACE_MS, type WorkstreamSupervisor } from './workstream-supervisor'
import { baseWorkstream, HOME } from './workstream-supervisor.test-fixture'

const hostRef = vi.hoisted((): { current: unknown } => ({ current: null }))
vi.mock('electron', () => ({ app: { on: () => {} } }))
vi.mock(
  '../native-chat/agent-session-wire/structured-agent-session-registry',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getStructuredAgentSessionHost: () => hostRef.current
  })
)
vi.mock('../runtime/rpc/methods/structured-agent-session-create', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createStructuredAgentSessionForWorktree: async ({
    envelope,
    worktree
  }: {
    envelope: AgentSessionMutationEnvelope
    worktree: string
  }) => {
    const workspaceId = worktree.slice('id:'.length)
    const record = sessionRecord(envelope.sessionId, {
      location: { workspaceId, workspaceKind: workspaceId === FOLDER ? 'folder' : 'git-worktree' }
    })
    harness.records.set(record.sessionId, record)
    return { ok: true, value: { fence: record.lease.runtimeFence } }
  }
}))
vi.mock(
  '../runtime/rpc/methods/orchestration-structured-worker-session',
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    sendStructuredWorkerPreamble: async () => 'accepted'
  })
)

const FOLDER = 'folder:attached'
const CREATED = 'repo::helper'
const WS = 'ws_helperexit'
const previousHooks = getWorkstreamWorkerHooks()
const asks = createAskRpcHarness()
let directory: string
let harness: SessionCallerHarness
let service: WorkstreamService
let supervisor: WorkstreamSupervisor
let runId: string
let creatorId: string
let dead: (sessionId: string) => void
const startedIds: string[] = []

type StartedHelper = {
  dispatch: DispatchContextRow & { assignee_handle: string }
  sessionId: string
  receipt: Record<string, unknown>
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  directory = await mkdtemp(join(tmpdir(), 'quirky-helper-exit-'))
  harness = createSessionCallerHarness(hostRef)
  const { db, runtime, records } = harness
  const askRuntime = asks.setup().runtime
  records.set(
    SESSION_Y,
    sessionRecord(SESSION_Y, {
      location: { workspaceKind: 'folder', workspaceId: FOLDER }
    })
  )

  const store = {
    getRecord: (id: string) => records.get(id) ?? null,
    listRecords: () => [...records.values()],
    onDeathEvidence: (listener: (sessionId: string) => void) => {
      dead = listener
    }
  }
  hostRef.current = { deps: { store }, subscribe: async () => () => {} }
  const unavailable = () => {
    throw new Error('Fixture has no live workspace or agent surface')
  }
  // SAFETY: These runtime fixtures provide only the catalog/record methods the placement reads.
  const inert = (value: object): never => value as never
  vi.spyOn(runtime, 'openAgentSessionRecordStore').mockResolvedValue(inert(store))
  vi.spyOn(runtime, 'getAskServices').mockReturnValue(askRuntime.getAskServices())
  vi.spyOn(runtime, 'getNestedWorkerMaxDepth').mockReturnValue(3)
  vi.spyOn(runtime, 'validateOrchestrationAgentLauncher').mockImplementation(() => {})
  vi.spyOn(runtime, 'getTerminalOrchestrationCliCommand').mockReturnValue('quirky')
  vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({ supported: true })
  vi.spyOn(runtime, 'showManagedTerminalWorkspace').mockResolvedValue(
    inert({ id: FOLDER, repoId: 'folder-repo' })
  )
  vi.spyOn(runtime, 'showRepo').mockResolvedValue(inert({ id: 'repo', kind: 'git' }))
  vi.spyOn(runtime, 'createManagedWorktree').mockResolvedValue(
    inert({
      worktree: { id: CREATED, repoId: 'repo' }
    })
  )
  vi.spyOn(runtime, 'listTerminals').mockResolvedValue(inert({ terminals: [] }))
  vi.spyOn(runtime, 'createTerminal').mockImplementation(unavailable)
  vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

  const saved = new WorkstreamStore(join(directory, 'workstreams'))
  runId = db.createRun({
    objective: 'Inspect fixture',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorQuirkySessionId: SESSION_X,
    workstreamId: WS
  }).id
  const record = baseWorkstream()
  await saved.save({
    ...record,
    id: WS,
    runId,
    home: { ...record.home, folderPath: directory, workspaceKey: HOME },
    orchestrator: { ...record.orchestrator, agentSessionId: SESSION_X },
    members: [{ ...record.members[0]!, ownership: 'attached', workspaceKey: FOLDER }]
  })
  creatorId = db.createDispatchContext({
    taskId: db.createTask({ runId, spec: 'Lead the review' }).id,
    assigneeHandle: ADDRESS_Y,
    creator: { kind: 'system' },
    maxDepth: 3
  }).id
  const ports: WorkstreamPorts = {
    workspaceDir: () => directory,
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
    repoIdentity: async ({ repoId }) => repoId,
    sessionWorkspace: async (sessionId) => {
      const location = records.get(sessionId)?.location
      return location
        ? { hostId: location.executionHostId, workspaceKey: workspaceKeyForSession(location) }
        : null
    },
    attachDestination: unavailable,
    readMemberEvidence: unavailable,
    liveWorkerCount: () => 0
  }
  service = new WorkstreamService({ store: saved, ports })
  expect(service.get(WS).workstream.runId).toBe(runId)
  bindWorkstreamService(runtime, service)
  setWorkstreamWorkerHooks(service.workerHooks())
  const ready = Promise.withResolvers<void>()
  supervisor = createWorkstreamSupervision(runtime).start({
    service,
    ports,
    resumeOrchestrator: unavailable,
    onDecisionsReady: ready.resolve
  }).supervisor
  await ready.promise
})

afterEach(async () => {
  supervisor?.stop()
  for (const id of startedIds.splice(0)) {
    releaseStructuredWorkerSession(id)
  }
  setWorkstreamWorkerHooks(previousHooks)
  harness?.close()
  asks.cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(directory, { recursive: true, force: true })
})

async function rpc(method: string, params: Record<string, unknown>, sessionId: string) {
  return resultOf(await harness.dispatch(orchestrationRequest(method, params, { sessionId })))
}

async function startHelper(
  worktree: 'current' | 'new-top-level' = 'current'
): Promise<StartedHelper> {
  const receipt = await rpc(
    'orchestration.workerStart',
    {
      spec: 'Review the lifecycle fixture',
      agent: 'claude',
      surface: 'chat',
      worktree,
      ...(worktree === 'new-top-level' ? { repo: 'repo', name: 'helper' } : {})
    },
    SESSION_Y
  )
  expect(receipt).toMatchObject({ state: 'ready', runId, mode: { mode: 'structured' } })
  const dispatch = harness.db.getDispatchContextById(String(receipt.dispatchId))
  if (!dispatch?.assignee_quirky_session_id || !dispatch.assignee_handle) {
    throw new Error(`No structured helper attachment: ${JSON.stringify(receipt)}`)
  }
  startedIds.push(dispatch.id)
  expect(dispatch).toMatchObject({ creator_dispatch_id: creatorId, depth: 2 })
  return {
    dispatch: { ...dispatch, assignee_handle: dispatch.assignee_handle },
    sessionId: dispatch.assignee_quirky_session_id,
    receipt
  }
}

async function reportDone({ dispatch, sessionId }: StartedHelper) {
  const result = await rpc(
    'orchestration.send',
    {
      type: 'worker_done',
      subject: 'Helper done',
      body: 'Private helper result',
      payload: JSON.stringify({
        taskId: dispatch.task_id,
        dispatchId: dispatch.id,
        outcome: 'succeeded'
      })
    },
    sessionId
  )
  expect(result).toMatchObject({ lifecycle: { action: 'completed', dispatchId: dispatch.id } })
}

function inbox(sessionId: string) {
  return rpc('orchestration.check', { types: 'worker_done,workstream_signal' }, sessionId)
}

async function observeExit(sessionId: string) {
  const { records } = harness
  const record = records.get(sessionId)!
  records.set(sessionId, {
    ...record,
    lease: {
      ...record.lease,
      deathEvidence: {
        kind: 'exit-observed',
        detail: 'fixture',
        observedAt: Date.now(),
        ownerFence: record.lease.runtimeFence
      }
    }
  })
  dead(sessionId)
  await vi.advanceTimersByTimeAsync(0)
}

it.each(['new-top-level', 'current'] as const)(
  'does not wake the Workstream after a helper in %s reports only to its creator',
  async (worktree) => {
    const helper = await startHelper(worktree)
    if (worktree === 'new-top-level') {
      expect(helper.receipt.workstreamMembership).toEqual({ workstreamId: WS, registered: true })
      expect(service.get(WS).workstream.members).toContainEqual(
        expect.objectContaining({
          hostId: 'local',
          workspaceKey: `worktree:${CREATED}`,
          ownership: 'owned'
        })
      )
    }
    await reportDone(helper)
    await observeExit(helper.sessionId)
    await vi.advanceTimersByTimeAsync(WORKER_EXIT_GRACE_MS)

    expect(await inbox(SESSION_X)).toMatchObject({ messages: [] })
    expect(await inbox(SESSION_Y)).toMatchObject({
      messages: [{ type: 'worker_done', subject: 'Helper done', body: 'Private helper result' }]
    })
  }
)

it.each(['the same Run', 'another Run'] as const)(
  'keeps the exit attached to its attempt when a follow-up starts in %s',
  async (placement) => {
    const helper = await startHelper()
    await reportDone(helper)
    const exiting = observeExit(helper.sessionId)

    const { db } = harness
    const sameRun = placement === 'the same Run'
    const nextRunId = sameRun
      ? runId
      : db.createRun({
          objective: 'A different Run',
          coordinatorHandle: null,
          coordinatorPaneKey: null
        }).id
    const next = db.createStartingWorkerDispatch({
      taskRunId: nextRunId,
      taskSpec: 'Review another fixture',
      creator: sameRun ? { kind: 'session', quirkySessionId: SESSION_Y } : { kind: 'system' },
      maxDepth: 3,
      startOptions: {}
    }).dispatch
    db.prepareStartingWorkerAuthority({
      dispatchId: next.id,
      handle: helper.dispatch.assignee_handle,
      paneKey: helper.dispatch.assignee_pane_key,
      processIncarnation: helper.dispatch.process_incarnation,
      hostScope: helper.dispatch.host_scope,
      worktreeId: FOLDER,
      effects: [],
      setupState: 'not_applicable'
    })
    db.markWorkerDispatchReady(next.id)
    await exiting

    await vi.advanceTimersByTimeAsync(WORKER_EXIT_GRACE_MS)
    expect(await inbox(SESSION_X)).toMatchObject({ messages: [] })
    await observeExit(helper.sessionId)
    await vi.advanceTimersByTimeAsync(WORKER_EXIT_GRACE_MS)
    expect(await inbox(SESSION_X)).toMatchObject({
      messages: [{ type: 'workstream_signal', subject: 'Workstream signal: worker-stopped' }]
    })
  }
)

it.each(['unreported', 'wrong Run', 'wrong workspace', 'wrong incarnation', 'missing incarnation'])(
  'wakes the Workstream when the member has %s settlement evidence',
  async (control) => {
    const helper = await startHelper()
    const { db } = harness
    if (control !== 'unreported') {
      await reportDone(helper)
    }
    switch (control) {
      case 'wrong Run': {
        const other = db.createRun({
          objective: 'Unrelated',
          coordinatorHandle: null,
          coordinatorPaneKey: null
        })
        db.db
          .prepare('UPDATE dispatch_contexts SET run_id = ? WHERE id = ?')
          .run(other.id, helper.dispatch.id)
        break
      }
      case 'wrong workspace':
        db.db
          .prepare('UPDATE worker_dispatches SET worktree_id = ? WHERE dispatch_id = ?')
          .run('folder:elsewhere', helper.dispatch.id)
        break
      case 'wrong incarnation':
      case 'missing incarnation':
        db.db
          .prepare('UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?')
          .run(
            control === 'wrong incarnation' ? `structured:${SESSION_X}` : null,
            helper.dispatch.id
          )
        break
    }

    await observeExit(helper.sessionId)
    expect(await inbox(SESSION_X)).toMatchObject({ messages: [] })
    await vi.advanceTimersByTimeAsync(WORKER_EXIT_GRACE_MS)
    expect(await inbox(SESSION_X)).toMatchObject({
      messages: [
        {
          type: 'workstream_signal',
          subject: 'Workstream signal: worker-stopped',
          body: `Worker ${helper.sessionId} stopped without reporting done`
        }
      ]
    })
  }
)
