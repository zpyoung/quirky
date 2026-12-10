import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceKey } from '../../../../../shared/folder-workspace-types'
import { DEFAULT_STAGE_LIMITS } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineStage
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import {
  WORKSTREAM_ONE_OFF_RPC_METHODS,
  workstreamOneOffListResult,
  workstreamOneOffStartResult
} from '../../../../../shared/fork-workstreams/workstream-rpc-contract'
import { isQuirkySessionId } from '../../../../../shared/quirky-session-address'
import { PipelineStore } from '../../../../fork-workstreams/pipeline-store'
import {
  WorkstreamService,
  type WorkstreamPorts
} from '../../../../fork-workstreams/workstream-service'
import { WorkstreamStore } from '../../../../fork-workstreams/workstream-store'
import type { OrchestrationSessionCaller } from '../../../orchestration/orchestration-caller-identity'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { ALL_RPC_METHODS } from '../index'
import { WORKSTREAM_ONE_OFF_METHODS } from './one-off-runs'
import type * as PipelinesModule from './pipelines'
import { bindWorkstreamService } from './workstreams'

const requireWorkstreamPipelines = vi.hoisted(() => vi.fn())
vi.mock('./pipelines', async (importOriginal) => ({
  ...(await importOriginal<typeof PipelinesModule>()),
  requireWorkstreamPipelines
}))

const NOTES: WorkspaceKey = 'folder:fw-notes'
const DOCS: WorkspaceKey = 'folder:fw-docs'

function makeStage(
  overrides: Partial<PipelineStage> & { id: string; name: string }
): PipelineStage {
  return {
    skill: null,
    prompt: `Run ${overrides.name}`,
    interactive: false,
    cast: null,
    continueSession: false,
    gate: { kind: 'orchestrator' },
    rounds: null,
    inputs: [],
    outputs: [],
    handoffTemplate: null,
    handoffApproval: false,
    skipConditions: [],
    required: false,
    limits: { ...DEFAULT_STAGE_LIMITS },
    ...overrides
  }
}

function definition(id: string, name: string, stages: PipelineStage[]): PipelineDefinition {
  return { id, name, description: `${name} pipeline`, defaultFor: [], stages }
}

function sessionCallerOf(sessionId: string): OrchestrationSessionCaller {
  if (!isQuirkySessionId(sessionId)) {
    throw new Error(`Not a Quirky session id: ${sessionId}`)
  }
  return {
    address: `quirky_session_id:${sessionId}`,
    terminalHandle: null,
    paneKey: null,
    quirkySessionId: sessionId,
    sessionId,
    workspaceId: 'fw-1'
  }
}

function workstreamPorts(root: string): WorkstreamPorts {
  let minted = 0
  return {
    workspaceDir: () => join(root, 'quirky', 'workspaces'),
    branchPrefix: () => Promise.resolve(null),
    fetchTracker: () => Promise.resolve(null),
    ensureProjectGroup: () => Promise.resolve('group-1'),
    createFolderWorkspace: () => Promise.resolve({ id: 'fw-1' }),
    removeFolderWorkspace: () => Promise.resolve(),
    mintOrchestratorSessionId: (agent) => `${agent}_session_${(minted += 1)}`,
    createRun: () => 'run_1',
    launchOrchestrator: () => Promise.resolve(),
    stopOrchestrator: () => Promise.resolve(),
    removeMember: () => Promise.resolve(),
    memberExists: () => Promise.resolve(true),
    repoIdentity: ({ repoId, hostId }) => Promise.resolve(`repo:${repoId}@${hostId}`),
    sessionWorkspace: () => Promise.resolve(null),
    attachDestination: () => Promise.reject(new Error('not used')),
    readMemberEvidence: () =>
      Promise.resolve({ exists: true, dirtyFileCount: 0, unpushedCommitCount: 0, review: 'none' }),
    liveWorkerCount: () => 0
  }
}

function findMethod(name: string) {
  const method = eraseRpcMethods(WORKSTREAM_ONE_OFF_METHODS).find(
    (candidate) => candidate.name === name
  )
  if (!method?.params) {
    throw new Error(`Method not found: ${name}`)
  }
  return { handler: method.handler, params: method.params }
}

async function call(name: string, params: unknown, ctx: RpcContext): Promise<unknown> {
  const method = findMethod(name)
  return method.handler(method.params.parse(params), ctx)
}

describe('one-off run RPC registration', () => {
  it('registers the four methods for every caller kind, with no user-transport gate', () => {
    expect(WORKSTREAM_ONE_OFF_METHODS.map((method) => method.name).toSorted()).toEqual(
      [...WORKSTREAM_ONE_OFF_RPC_METHODS].toSorted()
    )
    expect(WORKSTREAM_ONE_OFF_METHODS.every((method) => method.permission === 'workspace')).toBe(
      true
    )
    const registered = new Set(ALL_RPC_METHODS.map((method) => method.name))
    for (const name of WORKSTREAM_ONE_OFF_RPC_METHODS) {
      expect(registered.has(name), name).toBe(true)
    }
  })
})

describe('one-off run RPC handlers', () => {
  let root: string
  let service: WorkstreamService
  let runtime: QuirkyRuntimeService

  function bindRuntime(defaultTuiAgent: string | null): void {
    // SAFETY: the handlers read only getSettings().defaultTuiAgent from the runtime's store
    const store = { getSettings: () => ({ defaultTuiAgent }) } as never
    runtime = new QuirkyRuntimeService(store)
    // SAFETY: the handlers read only id, name and folderPath from a folder workspace
    const folders = [
      { id: 'fw-notes', name: 'notes', folderPath: root },
      { id: 'fw-docs', name: 'docs', folderPath: root }
    ] as never[]
    vi.spyOn(runtime, 'listFolderWorkspaces').mockReturnValue(folders)
    bindWorkstreamService(runtime, service)
  }

  function userCtx(): RpcContext {
    return { runtime, caller: { kind: 'desktop' } }
  }

  function agentCtx(sessionId: string): RpcContext {
    return {
      runtime,
      caller: { kind: 'local-cli' },
      orchestrationCaller: sessionCallerOf(sessionId)
    }
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'one-off-rpc-'))
    mkdirSync(join(root, 'quirky', 'workspaces'), { recursive: true })
    service = new WorkstreamService({
      store: new WorkstreamStore(join(root, 'profile', 'workstreams')),
      ports: workstreamPorts(root)
    })
    const store = new PipelineStore(() => join(root, 'quirky', 'workspaces'))
    await store.saveDefinition(
      'plain',
      definition('plain', 'Plain', [
        makeStage({ id: 'build', name: 'Build' }),
        makeStage({ id: 'review', name: 'Review' })
      ])
    )
    await store.saveDefinition(
      'ship',
      definition('ship', 'Ship', [
        makeStage({
          id: 'pr',
          name: 'Draft PR',
          gate: {
            kind: 'evidence',
            check: 'draft-pr-open',
            timeoutSeconds: 60,
            attempts: 1
          }
        })
      ])
    )
    requireWorkstreamPipelines.mockReturnValue({ store })
    bindRuntime('claude')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  const startedId = (result: unknown): string =>
    workstreamOneOffStartResult.parse(result).workstream.id

  const start = (ctx: RpcContext, params: Record<string, unknown> = {}) =>
    call(
      'workstream.oneOffStart',
      { workspaceKey: NOTES, pipelineId: 'plain', goal: 'Fix the redirect', ...params },
      ctx
    )

  it('starts a run for the user and names it after the workspace and pipeline', async () => {
    const result = await start(userCtx())

    expect(result).toMatchObject({
      workstream: {
        name: 'notes · Plain',
        settings: { liaisonEnabled: false },
        members: [{ workspaceKey: NOTES, ownership: 'attached' }],
        oneOff: { startedBy: { kind: 'user' }, goal: 'Fix the redirect', outcome: null }
      },
      warnings: []
    })
  })

  it('accepts an agent caller and records its session as the starter', async () => {
    const result = await start(agentCtx('claude_agent_1'))

    expect(result).toMatchObject({
      workstream: {
        oneOff: { startedBy: { kind: 'agent', agentSessionId: 'claude_agent_1', label: null } }
      }
    })
  })

  it('uses the default agent for the orchestrator unless one is named', async () => {
    await expect(start(userCtx())).resolves.toMatchObject({
      workstream: { orchestrator: { agent: 'claude' } }
    })
    await expect(
      start(userCtx(), { workspaceKey: DOCS, orchestratorAgent: 'codex' })
    ).resolves.toMatchObject({
      workstream: { orchestrator: { agent: 'codex' } }
    })
  })

  it('refuses to start without a goal or an issue', async () => {
    await expect(start(userCtx(), { goal: '   ' })).rejects.toMatchObject({
      reason: 'one_off_goal_required'
    })
  })

  it('refuses to start when no orchestrator agent is set or the default is blank', async () => {
    bindRuntime(null)
    await expect(start(userCtx())).rejects.toMatchObject({
      reason: 'one_off_orchestrator_unavailable'
    })
    bindRuntime('blank')
    await expect(start(userCtx())).rejects.toMatchObject({
      reason: 'one_off_orchestrator_unavailable'
    })
  })

  it('refuses a second run on the same workspace and names the active one', async () => {
    const first = await start(userCtx())

    await expect(start(agentCtx('claude_agent_1'))).rejects.toMatchObject({
      reason: 'one_off_run_active',
      data: { workstreamId: startedId(first) }
    })
  })

  it('refuses a workspace that belongs to an ordinary workstream', async () => {
    const ordinary = await service.create({ name: 'Checkout revamp', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(ordinary.id, {
      hostId: 'local',
      workspaceKey: NOTES,
      branch: null
    })

    await expect(start(userCtx())).rejects.toMatchObject({
      reason: 'workspace_in_other_workstream',
      data: { workstreamId: ordinary.id }
    })
  })

  it('refuses a git-only pipeline on a folder workspace', async () => {
    await expect(start(userCtx(), { pipelineId: 'ship' })).rejects.toMatchObject({
      reason: 'one_off_pipeline_unavailable',
      message: 'needs git (draft PR gate)'
    })
  })

  it('refuses an unknown pipeline and an unknown start stage', async () => {
    await expect(start(userCtx(), { pipelineId: 'missing' })).rejects.toMatchObject({
      reason: 'pipeline_not_found'
    })
    await expect(start(userCtx(), { startStageId: 'nope' })).rejects.toMatchObject({
      reason: 'stage_not_found'
    })
  })

  it('stops a run with outcome stopped, then refuses to stop it again', async () => {
    const started = await start(userCtx())
    const id = startedId(started)

    const stopped = await call('workstream.oneOffStop', { workstreamId: id }, userCtx())

    expect(stopped).toMatchObject({
      workstream: { id, oneOff: { outcome: 'stopped' }, archivedAt: expect.any(String) }
    })
    await expect(
      call('workstream.oneOffStop', { workstreamId: id }, userCtx())
    ).rejects.toMatchObject({
      reason: 'already_archived'
    })
  })

  it('lets an agent stop a run', async () => {
    const started = await start(userCtx())
    const id = startedId(started)

    await expect(
      call('workstream.oneOffStop', { workstreamId: id }, agentCtx('claude_agent_1'))
    ).resolves.toMatchObject({ workstream: { oneOff: { outcome: 'stopped' } } })
  })

  it('refuses to stop an unknown run or an ordinary workstream', async () => {
    const ordinary = await service.create({ name: 'Checkout revamp', orchestratorAgent: 'claude' })

    await expect(
      call('workstream.oneOffStop', { workstreamId: 'ws_missing' }, userCtx())
    ).rejects.toMatchObject({ reason: 'not_found' })
    await expect(
      call('workstream.oneOffStop', { workstreamId: ordinary.id }, userCtx())
    ).rejects.toMatchObject({ reason: 'not_one_off' })
  })

  it('lists one-off runs newest first, archived included, and never ordinary workstreams', async () => {
    await service.create({ name: 'Checkout revamp', orchestratorAgent: 'claude' })
    const first = await start(userCtx())
    const firstId = startedId(first)
    await call('workstream.oneOffStop', { workstreamId: firstId }, userCtx())
    await start(userCtx(), { workspaceKey: DOCS })

    const here = await call('workstream.oneOffList', { workspaceKey: NOTES }, userCtx())
    const all = await call('workstream.oneOffList', { all: true }, userCtx())

    expect(here).toMatchObject({
      runs: [{ id: firstId, oneOff: { outcome: 'stopped', workspaceKey: NOTES } }]
    })
    expect(
      workstreamOneOffListResult.parse(all).runs.map((run) => run.oneOff?.workspaceKey)
    ).toEqual([DOCS, NOTES])
  })

  it('reports the active run, the pipelines and their availability in preflight', async () => {
    const started = await start(userCtx())
    const id = startedId(started)

    const result = await call('workstream.oneOffPreflight', { workspaceKey: NOTES }, userCtx())

    expect(result).toMatchObject({
      workspaceLabel: 'notes',
      isFolder: true,
      activeRun: { workstreamId: id, name: 'notes · Plain', stageCount: 0 },
      otherWorkstream: null,
      dirtyFiles: [],
      liveAgentSessions: [],
      pipelines: expect.arrayContaining([
        expect.objectContaining({ id: 'plain', available: true, reason: null, stageCount: 2 }),
        expect.objectContaining({ id: 'ship', available: false, reason: 'needs-git' })
      ])
    })
  })

  it('reports the ordinary workstream holding a workspace in preflight', async () => {
    const ordinary = await service.create({ name: 'Checkout revamp', orchestratorAgent: 'claude' })
    await service.registerOwnedMember(ordinary.id, {
      hostId: 'local',
      workspaceKey: DOCS,
      branch: null
    })

    const result = await call('workstream.oneOffPreflight', { workspaceKey: DOCS }, userCtx())

    expect(result).toMatchObject({
      activeRun: null,
      otherWorkstream: { id: ordinary.id, name: 'Checkout revamp' }
    })
  })
})
