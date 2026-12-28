import type { Context } from '@quirky/plugin-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import { deliverPipelineHandoffs, queuePipelineHandoff } from '../domain/pipeline-handoff-delivery'
import type { PipelineRun } from '../pipeline-panel'
import { WorkstreamsDb } from '../store/workstreams-db'
import { handlePanelAction, handlePanelRead } from '../worker-panel'
import type { WorkstreamServices } from '../worker-tools'

const PROJECT = 'project:shop'

const run: PipelineRun = {
  runId: 'run1',
  pipelineId: 'feature',
  pipelineName: 'Feature',
  status: 'running',
  revision: 3,
  currentStageId: 'build',
  stages: [
    {
      id: 'build',
      name: 'Build',
      status: 'running',
      gate: 'tests',
      round: 1,
      attempts: 1,
      handoffNote: null,
      sessions: [{ sessionId: 's1', role: 'work', endedAt: null }],
      interactive: true,
      outputs: { code: 'src/x.js' },
      pendingDecisions: [],
      checks: []
    }
  ]
}

let db: WorkstreamsDb | null = null

afterEach(function () {
  if (db) {
    db.close()
  }
  db = null
})

function delay(ms: number) {
  const r = Promise.withResolvers()
  setTimeout(r.resolve, ms)
  return r.promise
}

type SentInput = {
  pluginKey: string
  name: string
  version: number
  projectKey: string
  input: Record<string, unknown>
}

function panelContext(
  invocation: Context['invocation'],
  send: (input: SentInput) => unknown
): Context {
  const context = {
    invocation,
    requests: {
      send: async function (input: SentInput) {
        const result = await send(input)
        return { available: true as const, result }
      },
      verify: async function () {
        return true
      }
    },
    projects: {
      catalog: async function () {
        return {
          approved: [PROJECT],
          projects: [{ id: 'shop', displayName: 'Shop', sourceRepoIds: [] }],
          repos: [],
          worktrees: [],
          folders: [],
          groups: [],
          detached: []
        }
      }
    },
    sessions: {
      list: async function () {
        return { sessions: [] }
      },
      inspect: async function () {
        return {
          found: true,
          state: 'active' as const,
          workspaceId: null,
          hostId: 'local',
          waitingReason: null
        }
      }
    },
    workspaces: {
      inspect: async function () {
        return {
          exists: true,
          reachable: true,
          kind: 'folder' as const,
          branch: null,
          headOid: null,
          dirty: false,
          dirtyPaths: [],
          unpushedCommits: null,
          merged: false,
          activeSessions: 0
        }
      }
    }
  }
  // SAFETY: the fake carries only the ports these handlers read.
  return context as unknown as Context
}

function servicesWith(lifecycle: WorkstreamLifecycle): WorkstreamServices {
  if (!db) {
    throw new Error('A workstream needs an open store')
  }
  // SAFETY: these panel actions only use lifecycle and db.
  return { db, lifecycle } as WorkstreamServices
}

function fakeSessions(): Context['sessions'] {
  const sessions = {
    launch: async function () {
      await delay(20)
      return {
        status: 'started' as const,
        sessionId: 'coord1',
        surface: 'chat' as const,
        agent: 'claude',
        model: null,
        startedAt: '2026-01-01T00:00:00Z'
      }
    }
  }
  // SAFETY: the fake implements only launch, the one port these tests use.
  return sessions as unknown as Context['sessions']
}

const desktop: Context['invocation'] = {
  kind: 'desktop',
  subject: 'owner',
  projectKeys: [PROJECT]
}

const noProject = async function () {
  return undefined
}

describe('panel pipeline wiring', function () {
  it('waits for the coordinator before applying at creation and never duplicates', async function () {
    db = new WorkstreamsDb(':memory:')
    const workspaces: Context['workspaces'] = {
      createFolder: async ({ name }) => ({
        status: 'created',
        workspaceId: `quirky.workstreams:folder:${name}`,
        hostId: 'local',
        path: `/work/${name}`,
        createdFiles: ['brief.md', 'plan.md', 'log.md']
      }),
      inspect: vi.fn(),
      deleteFolder: vi.fn(),
      createWorktree: vi.fn(),
      removeWorktree: vi.fn(),
      readFile: vi.fn(),
      writeFile: vi.fn(),
      copyFile: vi.fn(),
      createBareWorktree: vi.fn(),
      discardPreview: vi.fn(),
      discardWorktree: vi.fn()
    }
    const lifecycle = new WorkstreamLifecycle(db, { sessions: fakeSessions(), workspaces })
    const services = servicesWith(lifecycle)
    const seenAtControl: string[] = []
    const send = vi.fn(async function (_input: SentInput) {
      const ws = db ? db.listWorkstreams(PROJECT, { includeArchived: true })[0] : undefined
      seenAtControl.push(ws ? String(ws.orchestratorSessionId) : 'missing')
      return { ok: true }
    })
    const context = panelContext(desktop, send)
    const payload = {
      name: 'Checkout',
      goal: 'Ship it',
      operationId: 'create_op_1',
      pipelineId: 'feature',
      pipelineOperationId: 'pipe_op_1'
    }
    const first = await handlePanelAction(
      context,
      { projectKey: PROJECT, action: 'workstream.create', payload },
      services,
      noProject
    )
    expect(first).toMatchObject({ status: 'created', pipeline: { ok: true } })
    expect(seenAtControl).toEqual(['coord1'])
    const second = await handlePanelAction(
      context,
      { projectKey: PROJECT, action: 'workstream.create', payload },
      services,
      noProject
    )
    expect(second).toMatchObject({ status: 'created', pipeline: { ok: true } })
    expect(db.listWorkstreams(PROJECT, { includeArchived: true })).toHaveLength(1)
    expect(
      send.mock.calls.map(function (c) {
        return c[0].input.operationId
      })
    ).toEqual(['pipe_op_1', 'pipe_op_1'])
  })

  it('refuses pipeline control from a paired device without calling pipelines', async function () {
    db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const services = servicesWith(lifecycle)
    const created = await lifecycle.create({
      operationId: 'seed',
      projectKey: PROJECT,
      name: 'Seed',
      launchOrchestrator: false
    })
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    const send = vi.fn(async function () {
      return { ok: true }
    })
    const context = panelContext(
      { kind: 'paired-device', subject: 'phone', projectKeys: [PROJECT] },
      send
    )
    await expect(
      handlePanelAction(
        context,
        {
          projectKey: PROJECT,
          action: 'pipeline.control',
          payload: {
            workstreamId: created.workstream.id,
            controlAction: 'advance',
            operationId: 'op_phone'
          }
        },
        services,
        noProject
      )
    ).rejects.toThrow('scope_denied')
    expect(send).not.toHaveBeenCalled()
  })

  it('puts catalog and run in reads, blanking output paths for paired devices', async function () {
    db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const services = servicesWith(lifecycle)
    const created = await lifecycle.create({
      operationId: 'seed2',
      projectKey: PROJECT,
      name: 'Seed two',
      launchOrchestrator: false
    })
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    const send = async function (input: SentInput) {
      if (input.name === 'workstream.catalog') {
        return { definitions: [] }
      }
      return { run }
    }
    const overview = await handlePanelRead(
      panelContext(desktop, send),
      { projectKey: PROJECT, view: 'overview' },
      services,
      noProject
    )
    expect(overview).toMatchObject({
      pipelineCatalog: { available: true },
      canControl: true
    })
    const detail = await handlePanelRead(
      panelContext(desktop, send),
      { projectKey: PROJECT, view: 'detail', workstreamId: created.workstream.id },
      services,
      noProject
    )
    expect(detail).toMatchObject({
      pipeline: { available: true, run: { pipelineId: 'feature' } },
      canControl: true
    })
    const paired = await handlePanelRead(
      panelContext(
        {
          kind: 'paired-device',
          subject: 'phone',
          projectKeys: [PROJECT],
          readProjectKeys: [PROJECT]
        },
        send
      ),
      { projectKey: PROJECT, view: 'detail', workstreamId: created.workstream.id },
      services,
      noProject
    )
    expect(paired).toMatchObject({
      pipeline: { run: { stages: [{ outputs: { code: '' } }] } },
      canControl: false
    })
  })

  it('wakes the coordinator once for a queued pipeline direction', async function () {
    db = new WorkstreamsDb(':memory:')
    const lifecycle = new WorkstreamLifecycle(db, {})
    const created = await lifecycle.create({
      operationId: 'seed3',
      projectKey: PROJECT,
      name: 'Directed',
      launchOrchestrator: false
    })
    if (created.status !== 'created') {
      throw new Error(created.reason)
    }
    const ws = created.workstream
    ws.orchestratorSessionId = 'coord1'
    ws.activity.push({
      id: 'act_direction',
      kind: 'report',
      actor: 'quirky.pipelines',
      summary: 'Stage Build handed over',
      payload: { kind: 'stage-handoff', stageId: 'build', runId: 'run1' },
      createdAt: 1
    })
    db.updateWorkstreamCas(ws, ws.revision)
    queuePipelineHandoff(db, ws, 'act_direction', 2)
    const send = vi.fn(async function (_input: {
      operationId: string
      projectKey: string
      sessionId: string
      prompt: string
    }) {
      return { status: 'sent' as const }
    })
    const sessions = { send }
    await deliverPipelineHandoffs(db, sessions, PROJECT, function () {
      return 3
    })
    expect(send).toHaveBeenCalledTimes(1)
    const sent = send.mock.calls[0]![0]
    expect(sent.sessionId).toBe('coord1')
    expect(sent.prompt).toContain('stage_show')
    expect(sent.prompt).toContain('stage_launch')
    expect(sent.prompt).toContain('scopeId')
    expect(sent.prompt).toContain('never launch a second interactive')
    expect(sent.prompt).toContain('Stage Build handed over')
    await deliverPipelineHandoffs(db, sessions, PROJECT, function () {
      return 4
    })
    expect(send).toHaveBeenCalledTimes(1)
  })
})
