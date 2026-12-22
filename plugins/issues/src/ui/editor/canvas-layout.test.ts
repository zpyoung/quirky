import { describe, expect, it } from 'vitest'
import { WORKFLOW_STARTERS } from '../../workflows/workflow-starters'
import {
  workflowStepOutputs,
  type WorkflowDefinition,
  type WorkflowStep
} from '../../workflows/workflow-types'
import { parseWorkflowYaml } from '../../workflows/workflow-yaml'
import {
  WORKFLOW_EDGE_LABEL_HEIGHT,
  WORKFLOW_EDGE_LABEL_WIDTH,
  WORKFLOW_INSERT_SIZE,
  computeWorkflowCanvasLayout,
  workflowFitScale,
  workflowEdgeMidpoint,
  workflowNodeIsSelected,
  workflowNodeSelectionKey,
  workflowSelectedStepId,
  workflowSelectionKeyOfStep,
  type WorkflowCanvasLayout
} from './canvas-layout'
import { primaryEdgeOf } from './editor-model'

const BRANCHING_YAML = `id: hot-bugs
name: Hot bugs
claims_issue: true
approval: ask
max_active: 2
trigger:
  type: issue
  match: { kind: [bug] }
  accept_automation_filed: false
start: needs-design
steps:
  needs-design:
    condition: { labels_any: [needs-design] }
    yes: ask-for-design
    no: fix
  ask-for-design:
    issue_action: { comment: "Needs design" }
    next: end
  fix:
    action: worktree_run
    pipeline: bug-fix
    done: announce-pr
    failed: comment-failure
  announce-pr:
    issue_action: { comment: "Draft PR is up" }
    next: wait-merge
  wait-merge:
    wait: { for: pr_merged, timeout: 14d }
    met: file-follow-up
    not_met: tell-me-timeout
  file-follow-up:
    issue_action: { file: { kind: test_gap, title: "Regression test" } }
    next: end
  comment-failure:
    issue_action: { comment: "Failed: {{step.error}}" }
    next: tell-me
  tell-me:
    notify: { to: [desktop, mobile] }
    next: end
  tell-me-timeout:
    notify: { to: [desktop], text: "never merged" }
    next: end
`

function parsed(yaml: string, id: string): WorkflowDefinition {
  const { definition } = parseWorkflowYaml(id, yaml)
  if (!definition) {
    throw new Error('fixture does not parse')
  }
  return definition
}

function expectNoOverlap(layout: WorkflowCanvasLayout): void {
  for (const [index, a] of layout.nodes.entries()) {
    for (const b of layout.nodes.slice(index + 1)) {
      const apart =
        a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y
      expect(apart, `${a.id} overlaps ${b.id}`).toBe(true)
    }
  }
}

function expectedEdges(definition: WorkflowDefinition): { from: string; output: string }[] {
  return [
    { from: 'trigger', output: 'start' },
    ...Object.entries(definition.steps).flatMap(([stepId, step]) =>
      workflowStepOutputs(step).map(({ field }) => ({ from: `step:${stepId}`, output: field }))
    )
  ]
}

function expectEveryEdgeOnce(layout: WorkflowCanvasLayout, definition: WorkflowDefinition): void {
  const actual = layout.edges.map((edge) => `${edge.from}/${edge.output}`).sort()
  const expected = expectedEdges(definition)
    .map((edge) => `${edge.from}/${edge.output}`)
    .sort()
  expect(actual).toEqual(expected)
  const nodeIds = new Set(layout.nodes.map((node) => node.id))
  for (const edge of layout.edges) {
    expect(nodeIds.has(edge.from)).toBe(true)
    expect(nodeIds.has(edge.to)).toBe(true)
    expect(edge.points.length).toBeGreaterThanOrEqual(2)
  }
}

describe('computeWorkflowCanvasLayout', () => {
  it.each(WORKFLOW_STARTERS.map((starter) => [starter.id, starter.definition] as const))(
    'lays out the %s starter without overlap and with every edge once',
    (_id, definition) => {
      const layout = computeWorkflowCanvasLayout(definition)
      expectNoOverlap(layout)
      expectEveryEdgeOnce(layout, definition)
    }
  )

  it('lays out a branching graph without overlap and with every edge once', () => {
    const definition = parsed(BRANCHING_YAML, 'hot-bugs')
    const layout = computeWorkflowCanvasLayout(definition)
    expectNoOverlap(layout)
    expectEveryEdgeOnce(layout, definition)
  })

  it('puts a step one column right of its deepest predecessor', () => {
    const layout = computeWorkflowCanvasLayout(parsed(BRANCHING_YAML, 'hot-bugs'))
    const x = (id: string): number => layout.nodes.find((node) => node.id === id)?.x ?? Number.NaN
    expect(x('step:needs-design')).toBeGreaterThan(x('trigger'))
    expect(x('step:fix')).toBeGreaterThan(x('step:needs-design'))
    expect(x('step:wait-merge')).toBeGreaterThan(x('step:announce-pr'))
    expect(x('step:tell-me')).toBeGreaterThan(x('step:comment-failure'))
  })

  it('gives every output that points to end its own end node', () => {
    const definition = parsed(BRANCHING_YAML, 'hot-bugs')
    const layout = computeWorkflowCanvasLayout(definition)
    const endEdges = layout.edges.filter((edge) => edge.to.startsWith('end:'))
    expect(endEdges).toHaveLength(4)
    expect(new Set(endEdges.map((edge) => edge.to)).size).toBe(4)
    expect(layout.nodes.filter((node) => node.stepId === 'end')).toHaveLength(4)
  })

  it('marks failed and not_met outputs as failure edges and places their targets below the main row', () => {
    const layout = computeWorkflowCanvasLayout(parsed(BRANCHING_YAML, 'hot-bugs'))
    const toneOf = (from: string, output: string) =>
      layout.edges.find((edge) => edge.from === from && edge.output === output)?.tone
    expect(toneOf('step:fix', 'failed')).toBe('failure')
    expect(toneOf('step:wait-merge', 'not_met')).toBe('failure')
    expect(toneOf('step:fix', 'done')).toBe('normal')
    const y = (id: string): number => layout.nodes.find((node) => node.id === id)?.y ?? Number.NaN
    expect(y('step:comment-failure')).toBeGreaterThan(y('step:announce-pr'))
    expect(y('step:tell-me-timeout')).toBeGreaterThan(y('step:file-follow-up'))
  })

  it('labels outputs and leaves the trigger and single-output edges unlabeled', () => {
    const layout = computeWorkflowCanvasLayout(parsed(BRANCHING_YAML, 'hot-bugs'))
    const labelOf = (from: string, output: string) =>
      layout.edges.find((edge) => edge.from === from && edge.output === output)?.label
    expect(labelOf('step:needs-design', 'yes')).toBe('Yes')
    expect(labelOf('step:needs-design', 'no')).toBe('No')
    expect(labelOf('step:fix', 'failed')).toBe('Failed')
    expect(labelOf('step:wait-merge', 'not_met')).toBe('Not met')
    expect(labelOf('trigger', 'start')).toBe('')
    expect(labelOf('step:announce-pr', 'next')).toBe('')
  })

  it('keeps nodes apart and edges whole for a draft with a cycle, a dangling reference and an orphan', () => {
    const definition: WorkflowDefinition = {
      ...parsed(BRANCHING_YAML, 'hot-bugs'),
      steps: {
        a: { type: 'notify', to: ['desktop'], next: 'b' },
        b: { type: 'notify', to: ['desktop'], next: 'a' },
        c: { type: 'notify', to: ['desktop'], next: 'nowhere' }
      },
      start: 'a'
    }
    const layout = computeWorkflowCanvasLayout(definition)
    expectNoOverlap(layout)
    expectEveryEdgeOnce(layout, definition)
    expect(layout.nodes.some((node) => node.kind === 'missing' && node.stepId === 'nowhere')).toBe(
      true
    )
  })

  it('keeps a step named trigger apart from the trigger node in ids, edges and selection', () => {
    const definition: WorkflowDefinition = {
      ...parsed(BRANCHING_YAML, 'hot-bugs'),
      start: 'trigger',
      steps: { trigger: { type: 'notify', to: ['desktop'], next: 'end' } }
    }
    const layout = computeWorkflowCanvasLayout(definition)
    expectEveryEdgeOnce(layout, definition)
    const triggerNode = layout.nodes.find((node) => node.id === 'trigger')
    const stepNode = layout.nodes.find((node) => node.id === 'step:trigger')
    if (!triggerNode || !stepNode) {
      throw new Error('expected both a trigger node and a step node')
    }
    expect(triggerNode.kind).toBe('trigger')
    expect(stepNode.stepId).toBe('trigger')
    expect(layout.edges.filter((edge) => edge.from === 'trigger')).toMatchObject([
      { output: 'start', to: 'step:trigger' }
    ])
    expect(layout.edges.filter((edge) => edge.from === 'step:trigger')).toHaveLength(1)

    expect(workflowNodeSelectionKey(triggerNode)).toBe('trigger')
    expect(workflowNodeSelectionKey(stepNode)).toBe('step:trigger')
    expect(workflowNodeIsSelected(triggerNode, 'trigger')).toBe(true)
    expect(workflowNodeIsSelected(stepNode, 'trigger')).toBe(false)
    expect(workflowNodeIsSelected(stepNode, 'step:trigger')).toBe(true)
    expect(workflowNodeIsSelected(triggerNode, 'step:trigger')).toBe(false)

    expect(workflowSelectedStepId(workflowNodeSelectionKey(triggerNode))).toBeNull()
    expect(workflowSelectedStepId(workflowNodeSelectionKey(stepNode))).toBe('trigger')
    expect(workflowSelectionKeyOfStep('trigger')).toBe('step:trigger')
    expect(workflowSelectionKeyOfStep('tell-me')).toBe('tell-me')
    expect(workflowSelectedStepId(workflowSelectionKeyOfStep('tell-me'))).toBe('tell-me')
    expect(workflowSelectedStepId(null)).toBeNull()
    const selectedStep = workflowSelectedStepId(workflowNodeSelectionKey(stepNode))
    expect(selectedStep && definition.steps[selectedStep]).toBeTruthy()
    expect(primaryEdgeOf(definition, selectedStep)).toEqual({ from: 'trigger', output: 'next' })
  })

  it('sizes the canvas to contain every node and edge point', () => {
    const layout = computeWorkflowCanvasLayout(parsed(BRANCHING_YAML, 'hot-bugs'))
    for (const node of layout.nodes) {
      expect(node.x + node.width).toBeLessThanOrEqual(layout.width)
      expect(node.y + node.height).toBeLessThanOrEqual(layout.height)
    }
    for (const edge of layout.edges) {
      for (const point of edge.points) {
        expect(point.x).toBeGreaterThanOrEqual(0)
        expect(point.y).toBeGreaterThanOrEqual(0)
        expect(point.x).toBeLessThanOrEqual(layout.width)
        expect(point.y).toBeLessThanOrEqual(layout.height)
      }
    }
  })
})

function labelAndInsertBoxes(layout: WorkflowCanvasLayout) {
  return layout.edges.flatMap((edge) => [
    ...(edge.label
      ? [
          {
            name: `${edge.from} ${edge.output} label`,
            ...edge.labelAt,
            width: WORKFLOW_EDGE_LABEL_WIDTH,
            height: WORKFLOW_EDGE_LABEL_HEIGHT
          }
        ]
      : []),
    {
      name: `${edge.from} ${edge.output} insert`,
      x: edge.insertAt.x - WORKFLOW_INSERT_SIZE / 2,
      y: edge.insertAt.y - WORKFLOW_INSERT_SIZE / 2,
      width: WORKFLOW_INSERT_SIZE,
      height: WORKFLOW_INSERT_SIZE
    }
  ])
}

describe('edge labels and insert buttons', () => {
  const notify: WorkflowStep = { type: 'notify', to: ['desktop'], next: 'end' }

  it.each([
    ['the same target', 'a'],
    ['different targets', 'b']
  ])('stay apart when two exits lead to %s', (_name, no) => {
    const definition: WorkflowDefinition = {
      ...parsed(BRANCHING_YAML, 'hot-bugs'),
      start: 'check',
      steps: {
        check: { type: 'condition', when: {}, yes: 'a', no },
        a: notify,
        ...(no === 'b' ? { b: notify } : {})
      }
    }
    const boxes = labelAndInsertBoxes(computeWorkflowCanvasLayout(definition))
    for (const [index, a] of boxes.entries()) {
      for (const b of boxes.slice(index + 1)) {
        const apart =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y
        expect(apart, `${a.name} overlaps ${b.name}`).toBe(true)
      }
    }
  })
})

describe('workflowFitScale', () => {
  it('stops shrinking before 12px canvas text drops under 11px', () => {
    expect(12 * workflowFitScale(300, 2000)).toBeGreaterThanOrEqual(11)
    expect(workflowFitScale(2000, 300)).toBe(1)
  })
})

describe('workflowEdgeMidpoint', () => {
  it('returns the point halfway along the path length', () => {
    expect(
      workflowEdgeMidpoint([
        { x: 0, y: 0 },
        { x: 10, y: 0 },
        { x: 10, y: 10 }
      ])
    ).toEqual({ x: 10, y: 0 })
    expect(
      workflowEdgeMidpoint([
        { x: 0, y: 0 },
        { x: 20, y: 0 }
      ])
    ).toEqual({ x: 10, y: 0 })
  })
})
