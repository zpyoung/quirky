import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type {
  GateRecord,
  TaskGraphRunState
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { createHarness, MEMBER_API, MEMBER_FOLDER, ORCH_CALLER } from './pipeline-test-harness'
import { newTaskGraphState, newTaskRecord } from './task-graph-model'
import {
  createFakeEngine,
  createFakeWorker,
  GRAPH_STAGE,
  seedGraphRun,
  task,
  WS_ID,
  type Harness
} from './task-graph-test-fixtures'

let h: Harness

beforeEach(() => {
  h = createHarness({ liaisonEnabled: false })
})

afterEach(() => h.cleanup())

function passedFinalGate(head: string): GateRecord {
  return {
    id: 'gate_final',
    kind: 'final',
    memberKey: MEMBER_API,
    base: 'head_api_1',
    head,
    commands: ['pnpm test'],
    result: 'passed',
    via: 'local',
    ciRunUrl: null,
    failedCommand: null,
    outputTail: null,
    at: '2026-12-11T00:00:00.000Z'
  }
}

async function seedGraph(): Promise<void> {
  await seedGraphRun(h)
  h.gitDirty.set(h.apiDir, false)
  h.setStageKindSeams({
    scopedWorker: createFakeWorker(h).worker,
    taskGraphEngine: createFakeEngine().engine
  })
}

/** Gives the seeded stage a fresh graph state, which seedGraphRun leaves unset, then edits it. */
async function setGraph(change: (graph: TaskGraphRunState) => void): Promise<void> {
  await h.mutateWorkstream((draft) => {
    const state = draft.pipelineRun?.stages[GRAPH_STAGE]
    if (state) {
      const graph = newTaskGraphState()
      change(graph)
      state.taskGraph = graph
    }
  })
}

describe('requestAdvance on a task-graph stage', () => {
  it('refuses a folder-only graph with every task done and leaves the stage open for the final step', async () => {
    await seedGraph()
    await setGraph((graph) => {
      graph.tasks = [task('F', { memberKey: MEMBER_FOLDER })]
      graph.records = { F: { ...newTaskRecord(), status: 'accepted', degraded: 'folder' } }
      // keeps the scheduled pass from finishing the stage before the assertion
      graph.mainTreePaused = true
    })

    const result = await h.pipelines.requestAdvance(WS_ID, {}, ORCH_CALLER)
    await h.pipelines.settleStageWork()

    expect(result.outcome).toBe('gate-failed')
    if (result.outcome === 'gate-failed') {
      expect(result.gateResults.at(0)?.summary).toContain('task_graph_incomplete')
    }
    expect(h.getWorkstream().pipelineRun?.stages[GRAPH_STAGE]?.status).toBe('open')
  })

  it('still passes a git-member graph whose final gate passed at the integration head', async () => {
    await seedGraph()
    await setGraph((graph) => {
      graph.tasks = [task('A')]
      graph.records = { A: { ...newTaskRecord(), status: 'merged' } }
      graph.integrationHeadByMember = { [MEMBER_API]: 'head_api_2' }
      graph.gates = [passedFinalGate('head_api_2')]
    })

    const result = await h.pipelines.requestAdvance(WS_ID, {}, ORCH_CALLER)

    // the standard orchestrator gate runs next and may fail in the harness; only the kind refusal matters
    const summaries =
      result.outcome === 'gate-failed' ? result.gateResults.map((gate) => gate.summary) : []
    expect(summaries.join('\n')).not.toContain('task_graph_incomplete')
  })

  it('refuses a git-member graph whose final gate has not run', async () => {
    await seedGraph()
    await setGraph((graph) => {
      graph.tasks = [task('A')]
      graph.records = { A: { ...newTaskRecord(), status: 'merged' } }
      graph.integrationHeadByMember = { [MEMBER_API]: 'head_api_2' }
      graph.mainTreePaused = true
    })

    const result = await h.pipelines.requestAdvance(WS_ID, {}, ORCH_CALLER)
    await h.pipelines.settleStageWork()

    expect(result.outcome).toBe('gate-failed')
  })
})
