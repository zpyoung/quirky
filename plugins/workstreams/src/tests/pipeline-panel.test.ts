import type { Context } from '@quirky/plugin-sdk'
import { describe, expect, it, vi } from 'vitest'
import {
  controlPipeline,
  pipelineRunForCaller,
  readPipelineCatalog,
  readPipelineDetail,
  waitUntil,
  type PipelineCatalogDefinition,
  type PipelineRun
} from '../pipeline-panel'

const PROJECT = 'project:shop'

const definitions: PipelineCatalogDefinition[] = [
  {
    id: 'feature',
    name: 'Feature',
    defaultFor: ['task'],
    stages: [
      { id: 'build', name: 'Build', inputs: [] },
      { id: 'review', name: 'Review', inputs: [{ stageId: 'build', output: 'code' }] }
    ]
  },
  {
    id: 'fix',
    name: 'Fix',
    defaultFor: ['bug'],
    stages: [
      { id: 'triage', name: 'Triage', inputs: [] },
      { id: 'ship', name: 'Ship', inputs: [{ stageId: 'triage', output: 'plan' }] }
    ]
  }
]

const run: PipelineRun = {
  runId: 'run1',
  pipelineId: 'feature',
  pipelineName: 'Feature',
  status: 'running',
  revision: 3,
  currentStageId: 'review',
  stages: [
    {
      id: 'build',
      name: 'Build',
      status: 'passed',
      gate: 'tests',
      round: 1,
      attempts: 1,
      handoffNote: 'Built',
      sessions: [{ sessionId: 's1', role: 'work', endedAt: '2026-01-01T00:00:00Z' }],
      interactive: false,
      outputs: { code: 'src/x.js' },
      pendingDecisions: [],
      checks: ['tests: pass']
    },
    {
      id: 'review',
      name: 'Review',
      status: 'running',
      gate: 'approval',
      round: 2,
      attempts: 3,
      handoffNote: null,
      sessions: [{ sessionId: 's2', role: 'work', endedAt: null }],
      interactive: true,
      outputs: {},
      pendingDecisions: ['Approve?'],
      checks: []
    }
  ]
}

function contextWithSend(send: Context['requests']['send']): Context {
  const context = {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [PROJECT] },
    requests: {
      send,
      verify: async function () {
        return true
      }
    }
  }
  // SAFETY: the fake carries only the invocation/requests ports these helpers read.
  return context as unknown as Context
}

describe('pipeline requests', function () {
  it('reads a catalog and a detail through the declared requests', async function () {
    const send = vi.fn(async function (input: {
      pluginKey: string
      name: string
      version: number
      projectKey: string
      input: Record<string, unknown>
    }) {
      if (input.name === 'workstream.catalog') {
        return { available: true as const, result: { definitions } }
      }
      return { available: true as const, result: { run } }
    })
    const context = contextWithSend(send)
    expect(await readPipelineCatalog(context, PROJECT)).toEqual({
      available: true,
      definitions
    })
    expect(await readPipelineDetail(context, PROJECT, 'ws_1')).toEqual({
      available: true,
      run
    })
    expect(
      send.mock.calls.map(function (call) {
        return call[0].name
      })
    ).toEqual(['workstream.catalog', 'workstream.detail'])
    expect(send.mock.calls[1]?.[0].input).toEqual({ scopeId: 'ws_1' })
  })

  it('degrades reads when pipelines is off, denied, unreachable or unreadable', async function () {
    const off = contextWithSend(
      vi.fn(async function () {
        return { available: false as const, reason: 'not_enabled' as const }
      })
    )
    expect(await readPipelineCatalog(off, PROJECT)).toEqual({ available: false, definitions: [] })
    const denied = contextWithSend(
      vi.fn(async function () {
        throw new Error('scope_denied')
      })
    )
    expect(await readPipelineDetail(denied, PROJECT, 'ws_1')).toEqual({
      available: false,
      run: null
    })
    const broken = contextWithSend(
      vi.fn(async function () {
        throw new Error('worker crashed')
      })
    )
    expect(await readPipelineCatalog(broken, PROJECT)).toEqual({
      available: false,
      definitions: []
    })
    const unreadable = contextWithSend(
      vi.fn(async function () {
        return { available: true as const, result: { nope: 1 } }
      })
    )
    expect(await readPipelineDetail(unreadable, PROJECT, 'ws_1')).toEqual({
      available: false,
      run: null
    })
  })

  it('strips undefined control fields and refuses cleanly when unavailable', async function () {
    const send = vi.fn(async function (_input: { name: string; input: Record<string, unknown> }) {
      return { available: true as const, result: { ok: true } }
    })
    const context = contextWithSend(send)
    const result = await controlPipeline(context, PROJECT, {
      scopeId: 'ws_1',
      action: 'advance',
      operationId: 'op_1',
      stageId: 'review',
      handoffNote: undefined
    })
    expect(result).toEqual({ ok: true })
    const sent = send.mock.calls[0]?.[0]
    expect(sent?.name).toBe('workstream.control')
    expect(sent?.input).toEqual({
      scopeId: 'ws_1',
      action: 'advance',
      operationId: 'op_1',
      stageId: 'review'
    })
    const off = contextWithSend(
      vi.fn(async function () {
        return { available: false as const, reason: 'incompatible' as const }
      })
    )
    const refused = await controlPipeline(off, PROJECT, {
      scopeId: 'ws_1',
      action: 'stop',
      operationId: 'op_2',
      runId: 'run1'
    })
    expect(refused.ok).toBe(false)
    expect(refused.message).toContain('unavailable')
  })

  it('hides output paths from paired devices only', function () {
    expect(pipelineRunForCaller('desktop', run)).toBe(run)
    const paired = pipelineRunForCaller('paired-device', run)
    expect(paired?.stages[0]?.outputs).toEqual({ code: '' })
    expect(paired?.stages[0]?.handoffNote).toBe('Built')
    expect(pipelineRunForCaller('paired-device', null)).toBeNull()
  })
})

describe('waitUntil', function () {
  it('returns true once ready and false at the deadline', async function () {
    let polls = 0
    const ready = await waitUntil(
      function () {
        polls += 1
        return polls === 3
      },
      { timeoutMs: 1000, intervalMs: 1 }
    )
    expect(ready).toBe(true)
    expect(polls).toBe(3)
    const never = await waitUntil(
      function () {
        return false
      },
      { timeoutMs: 5, intervalMs: 1 }
    )
    expect(never).toBe(false)
  })
})
