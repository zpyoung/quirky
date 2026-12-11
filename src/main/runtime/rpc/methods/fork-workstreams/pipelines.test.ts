import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  AskAnswers,
  AskStatus
} from '../../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import type { WorkspaceKey } from '../../../../../shared/folder-workspace-types'
import { DEFAULT_STAGE_LIMITS } from '../../../../../shared/fork-workstreams/workstream-pipeline-schema'
import type {
  PipelineDefinition,
  PipelineStage
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import {
  WORKSTREAM_PIPELINE_RPC_METHODS,
  pipelineCreateResult,
  pipelineGetResult,
  pipelineListResult,
  pipelineStageSkillsResult,
  pipelineReadMemberStateResult,
  pipelineRunGateCheckResult,
  pipelineSaveDefinitionResult,
  pipelineSaveYamlResult,
  workstreamPipelineApplyResult,
  workstreamPipelineSwitchResult,
  workstreamStageAdvanceResult,
  workstreamStageHandoffResult,
  workstreamStageLaunchResult,
  workstreamStageShowResult,
  workstreamStageSkipRequestResult,
  workstreamStageVerdictResult
} from '../../../../../shared/fork-workstreams/workstream-rpc-contract'
import { isQuirkySessionId } from '../../../../../shared/quirky-session-address'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import {
  MemberGateLease,
  PipelineGateRunner,
  type ResolvedLocalWorkspace
} from '../../../../fork-workstreams/pipeline-gate-runner'
import { PipelineStore } from '../../../../fork-workstreams/pipeline-store'
import { WorkstreamDecisions } from '../../../../fork-workstreams/workstream-decisions'
import type { EscalationAskRegistry } from '../../../../fork-workstreams/workstream-escalation'
import { WorkstreamPipelines } from '../../../../fork-workstreams/workstream-pipelines'
import {
  WorkstreamService,
  type WorkstreamPorts
} from '../../../../fork-workstreams/workstream-service'
import { WorkstreamStore } from '../../../../fork-workstreams/workstream-store'
import type { OrchestrationSessionCaller } from '../../../orchestration/orchestration-caller-identity'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { workstreamBoundaryFor } from '../../workstream-boundary-gate'
import * as sessionCaller from '../../orchestration-session-caller'
import { ALL_RPC_METHODS } from '../index'
import { PIPELINE_METHODS, bindWorkstreamPipelines } from './pipelines'
import { bindWorkstreamService } from './workstreams'

const MEMBER_API: WorkspaceKey = 'worktree:repo::/w/api'
const MEMBER_FOLDER: WorkspaceKey = 'folder:member-folder'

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

function twoStageDefinition(overrides: Partial<PipelineDefinition> = {}): PipelineDefinition {
  return {
    id: 'custom',
    name: 'Custom pipeline',
    description: 'Two stage test pipeline',
    defaultFor: [],
    stages: [
      makeStage({
        id: 'implement',
        name: 'Implement',
        gate: { kind: 'orchestrator' }
      }),
      makeStage({
        id: 'review',
        name: 'Review',
        required: true,
        gate: { kind: 'reviewer' },
        rounds: {
          mode: 'check-then-fix',
          max: 3,
          stopOnNoProgress: true,
          check: {
            cast: { primary: { kind: 'agent', agent: 'codex' }, fallbacks: [] },
            skill: null,
            prompt: 'Review changes'
          },
          fix: {
            cast: { primary: { kind: 'agent', agent: 'claude' }, fallbacks: [] },
            skill: null,
            prompt: 'Fix findings'
          }
        }
      })
    ],
    ...overrides
  }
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

function memoryRegistry(): EscalationAskRegistry {
  let seq = 0
  return {
    register: async () => ({ askId: `ask_${(seq += 1)}` }),
    answer: () => ({ committed: true }),
    cancel: () => ({ committed: true }),
    onAskChanged: () => () => undefined,
    getAnswer: async (): Promise<{ status: AskStatus; answers?: AskAnswers } | null> => null,
    touch: () => undefined
  }
}

function workstreamPorts(root: string): WorkstreamPorts {
  let minted = 0
  return {
    workspaceDir: () => join(root, 'quirky', 'workspaces'),
    branchPrefix: () => Promise.resolve('you'),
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
  const method = eraseRpcMethods(PIPELINE_METHODS).find((candidate) => candidate.name === name)
  if (!method?.params) {
    throw new Error(`Method not found: ${name}`)
  }
  return { handler: method.handler, params: method.params }
}

async function call(name: string, params: unknown, ctx: RpcContext): Promise<unknown> {
  const method = findMethod(name)
  return method.handler(method.params.parse(params), ctx)
}

describe('pipeline RPC registration', () => {
  it('registers every pipeline RPC method in PIPELINE_METHODS and ALL_RPC_METHODS', () => {
    expect(PIPELINE_METHODS.map((m) => m.name).toSorted()).toEqual(
      [...WORKSTREAM_PIPELINE_RPC_METHODS].toSorted()
    )
    expect(PIPELINE_METHODS.every((m) => m.permission === 'workspace')).toBe(true)
    const registered = new Set(ALL_RPC_METHODS.map((m) => m.name))
    for (const name of WORKSTREAM_PIPELINE_RPC_METHODS) {
      expect(registered.has(name), name).toBe(true)
    }
  })

  it('never parks workstream.stage* or workstream.pipeline* methods on workstreamBoundaryFor', () => {
    const caller = sessionCallerOf('claude_orch_1')
    for (const method of WORKSTREAM_PIPELINE_RPC_METHODS) {
      expect(workstreamBoundaryFor(caller, method, { id: 'ws_1' }), method).toBeNull()
    }
  })
})

describe('pipeline RPC caller matrix and wire projection', () => {
  let root: string
  let memberDir: string
  let runtime: QuirkyRuntimeService
  let pipelineStore: PipelineStore
  let workstreamStore: WorkstreamStore
  let service: WorkstreamService
  let gateRunner: PipelineGateRunner
  let pipelines: WorkstreamPipelines
  let workstream: Workstream
  let launchCounter: number
  let startInteractive: ((sessionId: string) => Promise<void>) | undefined

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'pipeline-rpc-'))
    memberDir = join(root, 'member-api')
    mkdirSync(join(root, 'quirky', 'workspaces'), { recursive: true })
    mkdirSync(memberDir, { recursive: true })
    launchCounter = 0
    startInteractive = undefined

    runtime = new QuirkyRuntimeService()
    pipelineStore = new PipelineStore(() => join(root, 'quirky', 'workspaces'))
    workstreamStore = new WorkstreamStore(join(root, 'profile', 'workstreams'))
    service = new WorkstreamService({
      store: workstreamStore,
      ports: workstreamPorts(root)
    })
    bindWorkstreamService(runtime, service)

    const resolveLocalWorkspace = (workspaceKey: string): ResolvedLocalWorkspace | null =>
      workspaceKey === MEMBER_API
        ? { kind: 'git', path: memberDir, repoId: 'repo', branch: 'main' }
        : workspaceKey === MEMBER_FOLDER
          ? { kind: 'folder', path: memberDir }
          : null

    gateRunner = new PipelineGateRunner({
      userDataDir: join(root, 'profile'),
      lease: new MemberGateLease(),
      resolveLocalWorkspace,
      readAgentRows: () => [],
      getHostedReviewForBranch: async () => null
    })

    const decisions = new WorkstreamDecisions({
      workstreams: {
        get: (id) => service.get(id),
        resolveId: (id, caller) => service.resolveId(id, caller),
        mutate: (id, change) => service.mutate(id, change),
        activeIds: async () => (await service.list({})).map((s) => s.id)
      },
      registry: memoryRegistry(),
      signal: () => undefined,
      notify: () => undefined,
      dismissNotice: () => undefined,
      canMove: () => true,
      paneKeyFor: () => null,
      roleOf: (id, caller) => service.roleFor(id, caller),
      now: Date.now,
      setTimer: () => () => undefined
    })

    pipelines = new WorkstreamPipelines({
      workstreams: {
        get: (id) => service.get(id),
        mutate: (id, change) => service.mutate(id, change),
        activeIds: async () => (await service.list({})).map((s) => s.id)
      },
      pipelines: pipelineStore,
      decisions,
      gateRunner,
      signal: () => undefined,
      resolveLocalWorkspace,
      enabledAgents: () => [
        { agent: 'claude', isStructuredNativeChat: true },
        { agent: 'codex', isStructuredNativeChat: true }
      ],
      skillAvailability: () => ({
        existsOnHost: true,
        forAgent: () => ({ canLoad: true })
      }),
      launchWorker: async ({ agent, interactive }) => {
        const sessionId = `${agent}_stage_${(launchCounter += 1)}`
        const start = interactive ? startInteractive : undefined
        return start ? { sessionId, start: () => start(sessionId) } : { sessionId }
      },
      sendTurn: async () => ({ ok: true }),
      isSessionAlive: () => true,
      stopSession: async () => undefined,
      readGitHead: async () => 'oid_1',
      readTreeFingerprint: async () => 'fp_1',
      fileExists: async () => true
    })

    bindWorkstreamPipelines(runtime, {
      store: pipelineStore,
      pipelines,
      gateRunner,
      listStageSkills: async () => ['quirk:brainstorming']
    })

    workstream = await service.create({ name: 'Pipeline RPC test', orchestratorAgent: 'claude' })
    workstream = await service.registerOwnedMember(workstream.id, {
      hostId: 'local',
      workspaceKey: MEMBER_API,
      branch: 'you/test'
    })
    await pipelineStore.saveDefinition('custom', twoStageDefinition())
  })

  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  function desktopCtx(): RpcContext {
    return { runtime, caller: { kind: 'desktop' } }
  }

  function mobileCtx(): RpcContext {
    return { runtime, caller: { kind: 'paired-device', deviceId: 'phone-1' }, clientKind: 'mobile' }
  }

  function localCliCtx(): RpcContext {
    return { runtime, caller: { kind: 'local-cli' } }
  }

  function orchCtx(): RpcContext {
    return {
      runtime,
      caller: { kind: 'local-cli' },
      orchestrationCaller: sessionCallerOf(workstream.orchestrator.agentSessionId!)
    }
  }

  function failedSessionClaimCtx(): RpcContext {
    vi.spyOn(sessionCaller, 'resolveBoundaryCaller').mockResolvedValue(undefined)
    return {
      runtime,
      caller: { kind: 'local-cli' },
      orchestrationCompatibilityEvidence: { agentSessionId: 'claude_unverified' }
    }
  }

  it('allows library reads from any caller and restricts library mutations to user transport', async () => {
    const listed = pipelineListResult.parse(await call('pipeline.list', {}, localCliCtx()))
    expect(listed.pipelines.some((entry) => entry.id === 'custom')).toBe(true)

    const stageSkills = pipelineStageSkillsResult.parse(
      await call('pipeline.stageSkills', {}, mobileCtx())
    )
    expect(stageSkills.skills).toEqual(['quirk:brainstorming'])

    const fetched = pipelineGetResult.parse(await call('pipeline.get', { id: 'custom' }, orchCtx()))
    expect(fetched.pipeline.id).toBe('custom')

    const def = twoStageDefinition({ id: 'created-one', name: 'Created one' })
    for (const ctx of [
      { runtime },
      localCliCtx(),
      orchCtx(),
      {
        runtime,
        caller: { kind: 'paired-device' as const, deviceId: 'cli-1' },
        clientKind: 'runtime' as const
      },
      failedSessionClaimCtx()
    ]) {
      await expect(
        call('pipeline.create', { id: 'created-one', name: 'Created one', starter: 'blank' }, ctx)
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      await expect(
        call('pipeline.saveDefinition', { id: 'custom', definition: def }, ctx)
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      await expect(
        call(
          'pipeline.saveYaml',
          { id: 'custom', rawYaml: 'id: custom\nname: x\nstages: []\n' },
          ctx
        )
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    }

    const created = pipelineCreateResult.parse(
      await call(
        'pipeline.create',
        { id: 'created-one', name: 'Created one', starter: 'blank' },
        desktopCtx()
      )
    )
    expect(created.pipeline.id).toBe('created-one')

    const savedDef = pipelineSaveDefinitionResult.parse(
      await call(
        'pipeline.saveDefinition',
        {
          id: 'created-one',
          definition: twoStageDefinition({ id: 'created-one', name: 'Updated' })
        },
        mobileCtx()
      )
    )
    expect(savedDef.pipeline.definition?.name).toBe('Updated')

    const savedYaml = pipelineSaveYamlResult.parse(
      await call(
        'pipeline.saveYaml',
        { id: 'created-one', rawYaml: savedDef.pipeline.rawYaml },
        desktopCtx()
      )
    )
    expect(savedYaml.pipeline.valid).toBe(true)
  })

  it('enforces user transport on pipelineApply and pipelineSwitch and projects wire activity', async () => {
    for (const ctx of [{ runtime }, localCliCtx(), orchCtx(), failedSessionClaimCtx()]) {
      await expect(
        call('workstream.pipelineApply', { id: workstream.id, pipelineId: 'custom' }, ctx)
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    }

    const applied = workstreamPipelineApplyResult.parse(
      await call(
        'workstream.pipelineApply',
        { id: workstream.id, pipelineId: 'custom' },
        desktopCtx()
      )
    )
    expect(applied.workstream.pipelineRun?.pipelineId).toBe('custom')
    expect(
      applied.workstream.activity.some((entry) => entry.pipelineKind === 'pipeline-applied')
    ).toBe(true)
    expect(applied.workstream.activity.every((entry) => entry.kind !== 'pipeline-applied')).toBe(
      true
    )

    await expect(
      call(
        'workstream.pipelineSwitch',
        { id: workstream.id, pipelineId: 'custom', startStageId: 'review' },
        orchCtx()
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    const switched = workstreamPipelineSwitchResult.parse(
      await call(
        'workstream.pipelineSwitch',
        { id: workstream.id, pipelineId: 'custom', startStageId: 'review' },
        mobileCtx()
      )
    )
    expect(switched.workstream.pipelineRun?.currentStageId).toBe('review')
    expect(
      switched.workstream.activity.some((entry) => entry.pipelineKind === 'pipeline-switched')
    ).toBe(true)
  })

  it.each(['brainstorming', 'quirk:brainstorming'])(
    'binds saved %s before its first turn and restricts member reads to the active owner-host chat',
    async (skill) => {
      const { pipeline } = pipelineCreateResult.parse(
        await call(
          'pipeline.create',
          { id: 'feature', name: 'Feature', starter: 'feature' },
          desktopCtx()
        )
      )
      await pipelineStore.saveYaml(
        'feature',
        pipeline.rawYaml.replace('skill: brainstorming', `skill: ${skill}`)
      )
      const checkBindingAtStart = vi.fn(async (sessionId: string) => {
        const saved = workstreamStore.loadAll().find((record) => record.id === workstream.id)
        expect(saved?.pipelineRun).toMatchObject({
          currentStageId: 'brainstorm',
          stages: {
            brainstorm: {
              status: 'waiting-on-you',
              sessions: [{ sessionId, hostId: 'local', surface: 'chat', role: 'work', round: null }]
            }
          }
        })
      })
      startInteractive = checkBindingAtStart
      await call(
        'workstream.pipelineApply',
        { id: workstream.id, pipelineId: 'feature' },
        desktopCtx()
      )
      expect(checkBindingAtStart).toHaveBeenCalledOnce()
      const binding = service.get(workstream.id).workstream.pipelineRun?.stages.brainstorm
        ?.sessions[0]
      if (!binding) {
        throw new Error('Feature pipeline did not bind its brainstorm')
      }
      const session = sessionCallerOf(binding.sessionId)
      const verified = vi.spyOn(sessionCaller, 'resolveBoundaryCaller').mockResolvedValue(session)
      const inspect = (fields: object, ctx = localCliCtx()) =>
        call(
          'workstream.stageInspect',
          { id: workstream.id, ...fields },
          {
            ...ctx,
            orchestrationCompatibilityEvidence: { agentSessionId: session.sessionId }
          }
        )
      const git = {
        path: memberDir,
        head: 'oid',
        branch: 'you/test',
        isBare: false,
        isMainWorktree: false
      }
      const target = {
        executionHostId: 'local' as const,
        worktree: {
          ...git,
          git,
          id: 'repo::/w/api',
          repoId: 'repo',
          displayName: 'API',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          parentWorktreeId: null,
          childWorktreeIds: [],
          lineage: null
        }
      }
      const resolveTarget = vi.spyOn(runtime, 'resolveRuntimeFileTarget').mockResolvedValue(target)
      const branch = service.get(workstream.id).workstream.members[0]?.branch
      await expect(inspect({ operation: 'members' })).resolves.toEqual({
        kind: 'members',
        members: [{ workspaceKey: MEMBER_API, branch }]
      })
      await expect(inspect({ operation: 'members' }, mobileCtx())).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
      verified.mockResolvedValueOnce({ ...session, workspaceId: 'folder:wrong' })
      await expect(inspect({ operation: 'members' })).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
      const stage = (draft: Workstream) => draft.pipelineRun!.stages.brainstorm!
      await service.mutate(workstream.id, (draft) => {
        stage(draft).round = 1
      })
      await expect(inspect({ operation: 'members' })).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
      await service.mutate(workstream.id, (draft) => {
        stage(draft).round = 0
        stage(draft).sessions.push(binding)
      })
      await expect(inspect({ operation: 'members' })).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
      await service.mutate(workstream.id, (draft) => {
        stage(draft).sessions.pop()
      })

      mkdirSync(join(memberDir, 'src'))
      writeFileSync(join(memberDir, 'src', 'plan.txt'), 'current working copy\n')
      await expect(
        inspect({ operation: 'directory', member: MEMBER_API, path: 'src' })
      ).resolves.toEqual({
        kind: 'directory',
        entries: [{ name: 'plan.txt', kind: 'file' }],
        truncated: false
      })
      const file = { operation: 'file', member: MEMBER_API, path: 'src/plan.txt' }
      await expect(inspect(file)).resolves.toEqual({
        kind: 'file',
        content: 'current working copy\n'
      })
      resolveTarget.mockResolvedValueOnce({ ...target, executionHostId: 'runtime:another-host' })
      await expect(inspect(file)).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      resolveTarget.mockResolvedValueOnce({
        ...target,
        worktree: { ...target.worktree, id: 'repo::/w/another' }
      })
      await expect(inspect(file)).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      await expect(inspect({ ...file, member: 'worktree:repo::/w/other' })).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })

      const outside = join(root, 'outside.txt')
      writeFileSync(outside, 'outside workspace')
      symlinkSync(outside, join(memberDir, 'outside.txt'))
      await expect(inspect({ ...file, path: '../outside.txt' })).rejects.toThrow(
        'invalid_relative_path'
      )
      await expect(inspect({ ...file, path: outside })).rejects.toThrow('member-relative path')
      await expect(inspect({ ...file, path: 'outside.txt' })).rejects.toThrow('symbolic links')
      await expect(inspect({ ...file, path: '.git/config' })).rejects.toThrow('Git metadata')
      writeFileSync(join(memberDir, 'large.txt'), 'x'.repeat(64 * 1024 + 1))
      await expect(inspect({ ...file, path: 'large.txt' })).rejects.toThrow('file_too_large')
      writeFileSync(join(memberDir, 'src', '.git'), 'nested checkout marker')
      await expect(inspect(file)).rejects.toThrow('nested worktree')

      await service.mutate(workstream.id, (draft) => {
        draft.members = []
      })
      await expect(inspect(file)).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    }
  )

  it.each([MEMBER_API, MEMBER_FOLDER])(
    'routes implicit stage reads and handoffs to the relaunched binding for %s',
    async (memberKey) => {
      if (memberKey === MEMBER_FOLDER) {
        await service.registerOwnedMember(workstream.id, {
          hostId: 'local',
          workspaceKey: memberKey,
          branch: null
        })
      }
      await call(
        'workstream.pipelineApply',
        { id: workstream.id, pipelineId: 'custom' },
        desktopCtx()
      )

      const launch = async (relaunch: boolean) => {
        const result = workstreamStageLaunchResult.parse(
          await call(
            'workstream.stageLaunch',
            { role: 'work', memberWorkspaceKey: memberKey, brief: 'Implement', relaunch },
            orchCtx()
          )
        )
        if (!result.ok) {
          throw new Error('Expected stage launch')
        }
        return result.binding
      }
      const original = await launch(false)
      await service.mutate(workstream.id, (draft) => {
        draft.pipelineRun!.stages.implement!.sessions[0]!.endedAt = new Date().toISOString()
      })
      const relaunched = await launch(true)
      expect(relaunched).toMatchObject({ relaunchOf: original.sessionId, memberKey })

      const stageCaller = (sessionId: string): RpcContext => ({
        ...localCliCtx(),
        orchestrationCaller: sessionCallerOf(sessionId)
      })
      const current = stageCaller(relaunched.sessionId)
      const read = async (params: object, ctx: RpcContext) =>
        workstreamStageShowResult.parse(await call('workstream.stageShow', params, ctx)).stage
      const handoff = (params: object, ctx: RpcContext) =>
        call('workstream.stageHandoff', { note: 'Relaunched worker handoff', ...params }, ctx)

      expect(await read({}, current)).toMatchObject({
        stage: { id: 'implement' },
        state: { sessions: [expect.objectContaining({ endedAt: expect.any(String) }), relaunched] }
      })
      await handoff({}, current)
      expect((await read({}, current)).state.handoffNote).toBe('Relaunched worker handoff')
      expect((await read({ id: workstream.id, stageId: 'review' }, localCliCtx())).stage.id).toBe(
        'review'
      )
      await expect(read({ stageId: 'review' }, current)).rejects.toMatchObject({
        reason: 'stage_not_open'
      })

      for (const ctx of [
        stageCaller(original.sessionId),
        stageCaller('claude_foreign_stage'),
        failedSessionClaimCtx()
      ]) {
        await expect(read({}, ctx)).rejects.toMatchObject({ reason: 'workstream_not_found' })
      }
      await expect(
        handoff({ id: workstream.id }, stageCaller(original.sessionId))
      ).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })

      const updateBindings = (bindings: (typeof relaunched)[], round = 0) =>
        service.mutate(workstream.id, (draft) => {
          const state = draft.pipelineRun!.stages.implement!
          state.sessions = [state.sessions[0]!, ...bindings]
          state.round = round
        })
      await updateBindings([{ ...relaunched, hostId: 'runtime:peer-test' }])
      await expect(read({}, current)).rejects.toMatchObject({ reason: 'workstream_not_found' })
      await expect(handoff({ id: workstream.id }, current)).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
      await updateBindings([{ ...relaunched, round: 1 }], 2)
      await expect(read({}, current)).rejects.toMatchObject({ reason: 'workstream_not_found' })
      await updateBindings([relaunched, { ...relaunched, role: 'fix' }])
      await expect(read({}, current)).rejects.toMatchObject({ reason: 'caller_not_allowed' })
      await updateBindings([relaunched])

      const other = await service.create({
        name: 'Another workstream',
        orchestratorAgent: 'claude'
      })
      await call('workstream.pipelineApply', { id: other.id, pipelineId: 'custom' }, desktopCtx())
      await service.mutate(other.id, (draft) => {
        draft.pipelineRun!.stages.implement!.sessions.push(relaunched)
      })
      await expect(read({}, current)).rejects.toMatchObject({ reason: 'workstream_not_found' })
      await expect(handoff({}, current)).rejects.toMatchObject({ reason: 'workstream_not_found' })
      expect((await read({ id: workstream.id }, current)).state.handoffNote).toBe(
        'Relaunched worker handoff'
      )
      for (const id of [workstream.id, other.id]) {
        await service.mutate(id, (draft) => {
          draft.pipelineRun!.status = 'stopped'
        })
      }
      await expect(read({}, current)).rejects.toMatchObject({ reason: 'workstream_not_found' })
    }
  )

  it('enforces orchestrator/stage-session/user caller rules on stage methods', async () => {
    await call(
      'workstream.pipelineApply',
      { id: workstream.id, pipelineId: 'custom' },
      desktopCtx()
    )

    const shown = workstreamStageShowResult.parse(
      await call('workstream.stageShow', { id: workstream.id }, localCliCtx())
    )
    expect(shown.stage.stage.id).toBe('implement')

    // stageLaunch: orchestrator only (never user, never null session claim)
    for (const badCtx of [desktopCtx(), mobileCtx(), localCliCtx(), failedSessionClaimCtx()]) {
      await expect(
        call(
          'workstream.stageLaunch',
          { id: workstream.id, role: 'work', brief: 'Implement' },
          badCtx
        )
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    }

    const launchedWork = workstreamStageLaunchResult.parse(
      await call('workstream.stageLaunch', { role: 'work', brief: 'Implement' }, orchCtx())
    )
    expect(launchedWork.ok).toBe(true)
    if (!launchedWork.ok) {
      throw new Error('Expected ok launch')
    }
    const workSessionId = launchedWork.binding.sessionId
    const workCtx: RpcContext = {
      runtime,
      caller: { kind: 'local-cli' },
      orchestrationCaller: sessionCallerOf(workSessionId)
    }

    // stageHandoff: orchestrator or bound stage session; refuses user or failed claim
    await expect(
      call('workstream.stageHandoff', { id: workstream.id, note: 'nope' }, desktopCtx())
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    await expect(
      call('workstream.stageHandoff', { id: workstream.id, note: 'nope' }, failedSessionClaimCtx())
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    const handedOff = workstreamStageHandoffResult.parse(
      await call('workstream.stageHandoff', { note: 'Implemented' }, workCtx)
    )
    expect(handedOff.workstream.pipelineRun?.stages.implement?.handoffNote).toBe('Implemented')

    // stageAdvance (non-interactive): orchestrator only; refuses bound worker & user
    await expect(call('workstream.stageAdvance', {}, workCtx)).rejects.toMatchObject({
      reason: 'caller_not_allowed'
    })
    await expect(
      call('workstream.stageAdvance', { id: workstream.id }, desktopCtx())
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    const advanced = workstreamStageAdvanceResult.parse(
      await call('workstream.stageAdvance', {}, orchCtx())
    )
    expect(advanced.outcome).toBe('passed')
    expect(advanced.workstream.pipelineRun?.currentStageId).toBe('review')

    // stageLaunch check on review stage
    const launchedCheck = workstreamStageLaunchResult.parse(
      await call(
        'workstream.stageLaunch',
        { role: 'check', memberWorkspaceKey: MEMBER_API, brief: 'Check' },
        orchCtx()
      )
    )
    expect(launchedCheck.ok).toBe(true)
    if (!launchedCheck.ok) {
      throw new Error('Expected check launch')
    }
    const checkCtx: RpcContext = {
      runtime,
      caller: { kind: 'local-cli' },
      orchestrationCaller: sessionCallerOf(launchedCheck.binding.sessionId)
    }

    // stageVerdict: refuses user, orchestrator without relayedFrom, and failed claim; allows local non-author check
    for (const badCtx of [desktopCtx(), orchCtx(), localCliCtx(), failedSessionClaimCtx()]) {
      await expect(
        call(
          'workstream.stageVerdict',
          { id: workstream.id, verdict: 'pass', summary: 'good', findingKeys: [] },
          badCtx
        )
      ).rejects.toMatchObject({ reason: 'caller_not_allowed' })
    }

    const verdictResult = workstreamStageVerdictResult.parse(
      await call(
        'workstream.stageVerdict',
        { verdict: 'pass', summary: 'Clean review', findingKeys: [] },
        checkCtx
      )
    )
    expect(verdictResult.workstream.pipelineRun?.stages.review?.verdicts).toHaveLength(1)

    // Author check session is refused with verdict_from_author
    await service.mutate(workstream.id, (draft) => {
      draft.authorship = {
        [MEMBER_API]: [
          {
            sessionId: launchedCheck.binding.sessionId,
            agent: 'codex',
            model: null,
            family: 'openai',
            attributed: true,
            recordedAt: new Date().toISOString()
          }
        ]
      }
    })
    await expect(
      call(
        'workstream.stageVerdict',
        { verdict: 'pass', summary: 'Tainted', findingKeys: [] },
        checkCtx
      )
    ).rejects.toMatchObject({ reason: 'verdict_from_author' })
    expect(
      service
        .get(workstream.id)
        .workstream.activity.some((entry) => entry.kind === 'stage-verdict-refused')
    ).toBe(true)

    // stageSkipRequest: orchestrator files decision, user skips
    await expect(
      call('workstream.stageSkipRequest', { reason: 'skip' }, checkCtx)
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    const skipDecision = workstreamStageSkipRequestResult.parse(
      await call('workstream.stageSkipRequest', { reason: 'No longer needed' }, orchCtx())
    )
    expect(skipDecision.decision?.stage?.kind).toBe('stage-skip')
  })

  it('allows interactive stageAdvance from user transport and bound stage session', async () => {
    await pipelineStore.saveDefinition(
      'interactive-pipe',
      twoStageDefinition({
        id: 'interactive-pipe',
        stages: [makeStage({ id: 'design', name: 'Design', interactive: true })]
      })
    )
    await call(
      'workstream.pipelineApply',
      { id: workstream.id, pipelineId: 'interactive-pipe' },
      desktopCtx()
    )

    await expect(
      call('workstream.stageAdvance', { id: workstream.id }, localCliCtx())
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    const advanced = workstreamStageAdvanceResult.parse(
      await call('workstream.stageAdvance', { id: workstream.id }, desktopCtx())
    )
    expect(advanced.outcome).toBe('passed')
  })

  it('enforces relayedFrom verdict only for orchestrator targeting a remote check binding', async () => {
    await call(
      'workstream.pipelineApply',
      { id: workstream.id, pipelineId: 'custom' },
      desktopCtx()
    )
    await call('workstream.stageAdvance', {}, orchCtx())

    await service.mutate(workstream.id, (draft) => {
      const reviewState = draft.pipelineRun!.stages.review!
      reviewState.sessions.push(
        {
          sessionId: 'term_remote_check',
          role: 'check',
          memberKey: MEMBER_API,
          hostId: 'runtime:peer-1',
          surface: 'terminal',
          agent: 'codex',
          model: null,
          family: 'openai',
          castReason: 'remote',
          round: 1,
          relaunchOf: null,
          taintedAsAuthor: false,
          startedAt: new Date().toISOString(),
          endedAt: null
        },
        {
          sessionId: 'claude_local_check',
          role: 'check',
          memberKey: MEMBER_API,
          hostId: 'local',
          surface: 'chat',
          agent: 'claude',
          model: null,
          family: 'claude',
          castReason: 'local',
          round: 1,
          relaunchOf: null,
          taintedAsAuthor: false,
          startedAt: new Date().toISOString(),
          endedAt: null
        }
      )
    })

    // Non-orchestrator cannot relay
    await expect(
      call(
        'workstream.stageVerdict',
        {
          verdict: 'pass',
          summary: 'Relayed',
          findingKeys: [],
          relayedFrom: 'term_remote_check'
        },
        {
          runtime,
          caller: { kind: 'local-cli' },
          orchestrationCaller: sessionCallerOf('claude_local_check')
        }
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    // Orchestrator cannot relay a local check binding
    await expect(
      call(
        'workstream.stageVerdict',
        {
          verdict: 'pass',
          summary: 'Relayed local',
          findingKeys: [],
          relayedFrom: 'claude_local_check'
        },
        orchCtx()
      )
    ).rejects.toMatchObject({ reason: 'caller_not_allowed' })

    // Orchestrator relaying remote check binding succeeds
    const relayed = workstreamStageVerdictResult.parse(
      await call(
        'workstream.stageVerdict',
        {
          verdict: 'pass',
          summary: 'Remote review passed',
          findingKeys: [],
          relayedFrom: 'term_remote_check'
        },
        orchCtx()
      )
    )
    const lastVerdict = relayed.workstream.pipelineRun?.stages.review?.verdicts.at(-1)
    expect(lastVerdict?.relayedBy).toBe('orchestrator')
    expect(lastVerdict?.bySessionId).toBe('term_remote_check')
  })

  it('restricts peer gate methods to paired non-mobile runtime callers with no session claim', async () => {
    const checkSpy = vi.spyOn(gateRunner, 'executeLocalCheck').mockResolvedValue({
      memberKey: MEMBER_API,
      hostId: 'local',
      status: 'passed',
      summary: 'ok',
      outputTail: null
    })
    const stateSpy = vi.spyOn(gateRunner, 'readLocalMemberState').mockResolvedValue({
      head: 'abc123',
      treeFingerprint: 'abc123:00',
      diffLines: 12
    })

    const gateParams = {
      workspaceKey: MEMBER_API,
      check: { check: 'tests-pass', command: 'echo ok', timeoutSeconds: 60, checkWrittenPaths: [] }
    }
    const stateParams = { workspaceKey: MEMBER_API, base: 'main' }

    const iosPeer: RpcContext = { runtime, caller: { kind: 'paired-device', deviceId: 'ios-1' } }
    Reflect.set(iosPeer, 'clientKind', 'ios')
    const androidPeer: RpcContext = {
      runtime,
      caller: { kind: 'paired-device', deviceId: 'android-1' }
    }
    Reflect.set(androidPeer, 'clientKind', 'android')

    const forbiddenCallers: RpcContext[] = [
      { runtime },
      localCliCtx(),
      desktopCtx(),
      mobileCtx(),
      iosPeer,
      androidPeer,
      {
        runtime,
        caller: { kind: 'paired-device', deviceId: 'peer-1' },
        clientKind: 'runtime',
        orchestrationCaller: sessionCallerOf('claude_orch_1')
      },
      {
        runtime,
        caller: { kind: 'paired-device', deviceId: 'peer-1' },
        clientKind: 'runtime',
        orchestrationCompatibilityEvidence: { agentSessionId: 'claude_orch_1' }
      }
    ]

    for (const ctx of forbiddenCallers) {
      await expect(call('pipeline.runGateCheck', gateParams, ctx)).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
      await expect(call('pipeline.readMemberState', stateParams, ctx)).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
    }
    expect(checkSpy).not.toHaveBeenCalled()
    expect(stateSpy).not.toHaveBeenCalled()

    const peerCtx: RpcContext = {
      runtime,
      caller: { kind: 'paired-device', deviceId: 'peer-runtime-1' },
      clientKind: 'runtime'
    }
    const checkResult = pipelineRunGateCheckResult.parse(
      await call('pipeline.runGateCheck', gateParams, peerCtx)
    )
    expect(checkResult.status).toBe('passed')

    const stateResult = pipelineReadMemberStateResult.parse(
      await call('pipeline.readMemberState', stateParams, peerCtx)
    )
    expect(stateResult.head).toBe('abc123')
  })
})
