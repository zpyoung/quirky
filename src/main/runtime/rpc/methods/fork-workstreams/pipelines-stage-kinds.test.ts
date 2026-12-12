import { describe, expect, it, vi } from 'vitest'
import type { Workstream } from '../../../../../shared/fork-workstreams/workstream-types'
import { isQuirkySessionId } from '../../../../../shared/quirky-session-address'
import type { WorkstreamPipelines } from '../../../../fork-workstreams/workstream-pipelines'
import type { OrchestrationSessionCaller } from '../../../orchestration/orchestration-caller-identity'
import { QuirkyRuntimeService } from '../../../quirky-runtime'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { PIPELINE_METHODS, bindWorkstreamPipelines } from './pipelines'

const WORKSTREAM: Workstream = {
  id: 'ws_1',
  schemaVersion: 1,
  name: 'Stage kinds',
  slug: 'stage-kinds',
  ownerHostId: 'host-1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  archivedAt: null,
  tracker: null,
  branchBase: 'you/stage-kinds',
  settings: { workerCap: 4, defaultWorkerAgent: null },
  home: { hostId: 'host-1', workspaceKey: 'folder:home', folderPath: '/home' },
  orchestrator: {
    agent: 'claude',
    model: null,
    agentSessionId: 'claude_orch_1',
    providerSessionId: null,
    state: 'running',
    restarts: []
  },
  runId: 'run-1',
  members: [],
  todos: [],
  activity: []
}

const TASK = {
  id: 'T1',
  title: 'Add the endpoint',
  contract: 'Expose GET /x',
  acceptance: ['pnpm test'],
  scopeFiles: ['src/x.ts'],
  memberKey: 'worktree:repo::/w/api',
  dependsOn: [],
  orderAfter: []
}

const LENS_REPORT = {
  lensId: 'correctness',
  sessionId: 'claude_lens_1',
  status: 'reported',
  findings: [],
  suppressedCount: 0,
  contestedCount: 0,
  advisoryCount: 0
}

const RULING = {
  findingId: 'COR-1',
  decision: 'accept',
  effectiveSeverity: null,
  reason: 'real bug',
  by: 'orchestrator',
  at: '2026-12-01T00:00:00.000Z'
}

const FIX_PACKET = {
  id: 'P1',
  findingIds: ['COR-1'],
  scopeFiles: ['src/x.ts'],
  acceptance: ['pnpm test'],
  brief: 'Fix the null check',
  memberKey: 'worktree:repo::/w/api'
}

type FacadeOp =
  | 'submitTaskGraph'
  | 'amendTaskGraph'
  | 'taskAction'
  | 'recordRework'
  | 'recordLensReport'
  | 'relaunchLens'
  | 'submitRulings'
  | 'submitFixPackets'
  | 'vetoRuling'

const stubOp = (): Promise<Workstream> => Promise.resolve(WORKSTREAM)

function stubFacade() {
  return {
    submitTaskGraph: vi.fn(stubOp),
    amendTaskGraph: vi.fn(stubOp),
    taskAction: vi.fn(stubOp),
    recordRework: vi.fn(stubOp),
    recordLensReport: vi.fn(stubOp),
    relaunchLens: vi.fn(stubOp),
    submitRulings: vi.fn(stubOp),
    submitFixPackets: vi.fn(stubOp),
    vetoRuling: vi.fn(stubOp)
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

function setup() {
  const runtime = new QuirkyRuntimeService()
  const facade = stubFacade()
  bindWorkstreamPipelines(runtime, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers under test call only the stage-kind facade methods stubbed above.
    pipelines: facade as unknown as WorkstreamPipelines,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stage-kind handlers never touch the store.
    store: {} as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stage-kind handlers never touch the gate runner.
    gateRunner: {} as never
  })
  const sessionCtx = (sessionId: string): RpcContext => ({
    runtime,
    caller: { kind: 'local-cli' },
    orchestrationCaller: sessionCallerOf(sessionId)
  })
  return { runtime, facade, sessionCtx }
}

async function call(name: string, params: unknown, ctx: RpcContext): Promise<unknown> {
  const method = eraseRpcMethods(PIPELINE_METHODS).find((candidate) => candidate.name === name)
  if (!method?.params) {
    throw new Error(`Method not found: ${name}`)
  }
  return method.handler(method.params.parse(params), ctx)
}

describe('stage-kind RPC methods', () => {
  const ORCHESTRATOR_CASES: [string, FacadeOp, Record<string, unknown>][] = [
    [
      'workstream.stageTasksSubmit',
      'submitTaskGraph',
      { id: 'ws_1', stageId: 'implement', tasks: [TASK] }
    ],
    [
      'workstream.stageTasksAmend',
      'amendTaskGraph',
      { stageId: 'implement', add: [{ ...TASK, id: 'T2' }] }
    ],
    [
      'workstream.stageTaskAction',
      'taskAction',
      { taskId: 'T1', action: 'complete', head: 'abc123', reason: 'built by hand' }
    ],
    [
      'workstream.stageRework',
      'recordRework',
      { checkpointId: 'cp1', taskId: 'T4', reason: 'builds on T2' }
    ],
    ['workstream.stageLensRelaunch', 'relaunchLens', { lensId: 'correctness' }],
    ['workstream.stageRulings', 'submitRulings', { rulings: [RULING] }],
    ['workstream.stageFixPackets', 'submitFixPackets', { packets: [FIX_PACKET] }]
  ]

  it.each(ORCHESTRATOR_CASES)(
    '%s routes to the facade as the orchestrator session',
    async (name, op, params) => {
      const { facade, sessionCtx } = setup()
      const parsed = eraseRpcMethods(PIPELINE_METHODS)
        .find((candidate) => candidate.name === name)
        ?.params?.parse(params)

      const result = await call(name, params, sessionCtx('claude_orch_1'))

      expect(result).toEqual({ workstream: WORKSTREAM })
      expect(facade[op]).toHaveBeenCalledTimes(1)
      // a rework from the orchestrator always records a supersede ruling
      const expected = op === 'recordRework' ? { ...parsed, supersede: true } : parsed
      expect(facade[op]).toHaveBeenCalledWith(params.id, expected, {
        agentSessionId: 'claude_orch_1',
        userTransport: false
      })
    }
  )

  it('stageLensReport hands the bound lens session to the facade', async () => {
    const { facade, sessionCtx } = setup()

    await call('workstream.stageLensReport', { report: LENS_REPORT }, sessionCtx('claude_lens_1'))

    expect(facade.recordLensReport).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ report: expect.objectContaining({ lensId: 'correctness' }) }),
      { agentSessionId: 'claude_lens_1', userTransport: false }
    )
  })

  it('stageVeto routes a desktop caller to the facade as the user', async () => {
    const { facade, runtime } = setup()

    await call(
      'workstream.stageVeto',
      { id: 'ws_1', findingId: 'COR-1' },
      { runtime, caller: { kind: 'desktop' } }
    )

    expect(facade.vetoRuling).toHaveBeenCalledWith(
      'ws_1',
      { id: 'ws_1', findingId: 'COR-1' },
      { agentSessionId: null, userTransport: true }
    )
  })

  it('stageVeto rejects every caller that is not the user', async () => {
    const { facade, runtime, sessionCtx } = setup()
    const params = { id: 'ws_1', findingId: 'COR-1' }

    for (const ctx of [
      { runtime },
      { runtime, caller: { kind: 'local-cli' as const } },
      sessionCtx('claude_orch_1'),
      {
        runtime,
        caller: { kind: 'paired-device' as const, deviceId: 'cli-1' },
        clientKind: 'runtime' as const
      }
    ]) {
      await expect(call('workstream.stageVeto', params, ctx)).rejects.toMatchObject({
        reason: 'caller_not_allowed'
      })
    }
    expect(facade.vetoRuling).not.toHaveBeenCalled()
  })

  it('surfaces a facade refusal from the role check unchanged', async () => {
    const { facade, sessionCtx } = setup()
    const refusal = Object.assign(new Error('Only the orchestrator can submit tasks.'), {
      reason: 'caller_not_allowed'
    })
    facade.submitTaskGraph.mockRejectedValueOnce(refusal)

    await expect(
      call('workstream.stageTasksSubmit', { tasks: [TASK] }, sessionCtx('claude_other_1'))
    ).rejects.toBe(refusal)
  })
})
