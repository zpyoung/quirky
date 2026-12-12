// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TaskGraphRunState } from '../../../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { Decision } from '../../../../shared/fork-workstreams/workstream-decision-types'
import type { StageRunState } from '../../../../shared/fork-workstreams/workstream-pipeline-types'
import { i18n } from '../../i18n/i18n'
import { StageTaskGraphCard, taskGraphShape } from './StageTaskGraphCard'
import {
  makeRecord,
  makeStage,
  makeState,
  makeStageDecision,
  makeSummary,
  makeTask,
  makeTaskGraphConfig,
  mountNode,
  unmountAll
} from './StageTaskGraphTestFixtures'

function makeGraph(overrides: Partial<TaskGraphRunState> = {}): TaskGraphRunState {
  return {
    tasks: [
      makeTask('t1', { scopeFiles: ['src/a.ts', 'src/b.ts'] }),
      makeTask('t2', { dependsOn: ['t1'] }),
      makeTask('t3', { dependsOn: ['t1'], orderAfter: ['t2'] }),
      makeTask('t4', { dependsOn: ['t1'] })
    ],
    revision: 1,
    amendments: [],
    records: {
      t1: makeRecord({ status: 'merged', attempt: 1 }),
      t2: makeRecord({ status: 'running', attempt: 2 }),
      t3: makeRecord({ heldBy: ['ck1'] }),
      t4: makeRecord({ waitingForSlotSince: '2026-12-07T10:05:00.000Z' })
    },
    greenByMember: { quirky: 'abcdef1234567' },
    integrationHeadByMember: {},
    gates: [
      {
        id: 'g1',
        kind: 'merge',
        memberKey: 'quirky',
        base: 'a',
        head: 'b',
        commands: [],
        result: 'passed',
        via: 'local',
        ciRunUrl: null,
        failedCommand: null,
        outputTail: null,
        at: '2026-12-07T10:04:00.000Z'
      }
    ],
    checkpoints: [
      {
        id: 'ck1',
        base: 'a',
        head: 'b',
        covers: ['t1'],
        holds: ['t3'],
        status: 'reviewing',
        round: null
      }
    ],
    approval: 'not-required',
    mainTreePaused: false,
    ...overrides
  }
}

function render(
  taskGraph: TaskGraphRunState | null,
  state: Partial<StageRunState> = {},
  decisions?: Decision[]
): HTMLElement {
  const stage = makeStage('build', { kind: 'task-graph', taskGraph: makeTaskGraphConfig(3) })
  return mountNode(
    <StageTaskGraphCard
      summary={makeSummary(stage, makeState('build', { taskGraph, ...state }))}
      decisions={decisions}
    />
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
})

afterEach(unmountAll)

describe('taskGraphShape', () => {
  it('derives edge counts, critical path and peak width', () => {
    expect(taskGraphShape(makeGraph().tasks)).toEqual({
      dependencies: 3,
      orderings: 1,
      criticalPath: 3,
      peakWidth: 2
    })
  })

  it('terminates on a cycle', () => {
    const shape = taskGraphShape([
      makeTask('a', { dependsOn: ['b'] }),
      makeTask('b', { dependsOn: ['a'] })
    ])
    expect(shape.criticalPath).toBeGreaterThan(0)
  })
})

describe('StageTaskGraphCard', () => {
  it('shows shape, green head, tasks with held and slot-wait detail, and checkpoints', () => {
    const container = render(makeGraph())
    expect(container.querySelector('[data-testid="task-graph-shape"]')?.textContent).toBe(
      'Tasks 4 · dependencies 3 · ordering 1 · critical path 3 · peak width 2 of 3'
    )
    const green = container.querySelector('[data-testid="task-graph-green-quirky"]')?.textContent
    expect(green).toContain('abcdef1')
    expect(green).not.toContain('abcdef12')
    expect(green).toContain('passed')
    const t1 = container.querySelector('[data-testid="task-row-t1"]')?.textContent ?? ''
    expect(t1).toContain('Task t1')
    expect(t1).toContain('merged')
    expect(t1).toContain('src/a.ts +1 more')
    expect(container.querySelector('[data-testid="task-row-t2"]')?.textContent).toContain(
      'attempt 2'
    )
    expect(container.querySelector('[data-testid="task-detail-held"]')?.textContent).toBe(
      'held · checkpoint ck1'
    )
    expect(container.querySelector('[data-testid="task-detail-slot"]')?.textContent).toBe(
      'ready · waiting for a slot'
    )
    const checkpoint = container.querySelector('[data-testid="checkpoint-row-ck1"]')?.textContent
    expect(checkpoint).toContain('reviewing')
    expect(checkpoint).toContain('covers t1')
    expect(checkpoint).toContain('holds t3')
    expect(container.querySelector('[data-testid="task-graph-degraded-banner"]')).toBeNull()
    expect(container.querySelector('[data-testid="task-graph-stalled-banner"]')).toBeNull()
  })

  it('shows the stalled banner above the list with the stop reason', () => {
    const graph = makeGraph({
      records: { t1: makeRecord({ status: 'stopped', stopReason: 'gate failed twice' }) }
    })
    const container = render(graph, { status: 'waiting-on-you' }, [
      makeStageDecision('build', 'stage-stalled')
    ])
    const banner = container.querySelector('[data-testid="task-graph-stalled-banner"]')
    expect(banner?.textContent).toContain('Nothing can run')
    expect(container.querySelector('[data-testid="task-detail-stopped"]')?.textContent).toBe(
      'gate failed twice'
    )
    const list = container.querySelector('[data-testid="task-graph-tasks"]')!
    expect(banner!.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the stalled banner hidden when the stage waits on something else', () => {
    const graph = makeGraph()
    const bannerFor = (decisions?: Decision[]) =>
      render(graph, { status: 'waiting-on-you' }, decisions).querySelector(
        '[data-testid="task-graph-stalled-banner"]'
      )

    expect(bannerFor()).toBeNull()
    expect(bannerFor([makeStageDecision('build', 'round-cap')])).toBeNull()
    expect(bannerFor([makeStageDecision('build', 'stage-stalled', 'settled')])).toBeNull()
    expect(bannerFor([makeStageDecision('other', 'stage-stalled')])).toBeNull()
  })

  it('lists a member whose gate failed before any green with a no-green marker', () => {
    const [gate] = makeGraph().gates
    const container = render(
      makeGraph({
        greenByMember: { quirky: 'abcdef1234567' },
        gates: [
          gate!,
          { ...gate!, id: 'g2', memberKey: 'docs', result: 'failed', failedCommand: 'pnpm test' }
        ]
      })
    )

    const docs = container.querySelector('[data-testid="task-graph-green-docs"]')?.textContent
    expect(docs).toContain('no green yet')
    expect(docs).toContain('failed')
    expect(
      container.querySelector('[data-testid="task-graph-green-quirky"]')?.textContent
    ).toContain('abcdef1')
  })

  it('shows the degraded banner for folder members', () => {
    const container = render(
      makeGraph({ records: { t1: makeRecord({ status: 'running', degraded: 'folder' }) } })
    )
    expect(
      container.querySelector('[data-testid="task-graph-degraded-banner"]')?.textContent
    ).toContain('Degraded')
  })

  it('shows the empty state while the graph has no tasks', () => {
    const container = render(
      makeGraph({ tasks: [], records: {}, greenByMember: {}, gates: [], checkpoints: [] })
    )
    expect(container.querySelector('[data-testid="task-graph-empty"]')?.textContent).toBe(
      'Waiting for the task graph'
    )
    expect(container.querySelector('[data-testid="task-graph-tasks"]')).toBeNull()
  })

  it('renders nothing for standard stages', () => {
    expect(render(null).innerHTML).toBe('')
  })
})
