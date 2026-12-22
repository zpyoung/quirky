import {
  WORKFLOW_END_STEP,
  workflowStepOutputs,
  type StepRef,
  type WorkflowDefinition,
  type WorkflowStep
} from '../../workflows/workflow-types'
import { WORKFLOW_TRIGGER_ID, workflowOutputFieldLabel } from './editor-model'

export const WORKFLOW_NODE_WIDTH = 156
export const WORKFLOW_NODE_HEIGHT = 58
export const WORKFLOW_END_NODE_WIDTH = 64
export const WORKFLOW_END_NODE_HEIGHT = 28

const COLUMN_GAP = 148
/** Every bend sits this far short of the next column, which keeps the labels' side of the gap clear. */
const BEND_INSET = 16
const PORT_SPACING = 22
export const WORKFLOW_EDGE_LABEL_WIDTH = 88
export const WORKFLOW_EDGE_LABEL_HEIGHT = 14
export const WORKFLOW_INSERT_SIZE = 20
const INSERT_OFFSET = WORKFLOW_EDGE_LABEL_WIDTH + 8 + WORKFLOW_INSERT_SIZE / 2
/** Canvas text is 12px, so fitting never takes it under 11px; a wider graph scrolls instead. */
const MIN_FIT_SCALE = 11 / 12
const ROW_GAP = 46
const MARGIN_X = 24
const MARGIN_Y = 44
const FAILURE_OUTPUTS: ReadonlySet<string> = new Set(['failed', 'not_met'])

export type WorkflowCanvasPoint = { x: number; y: number }

export type WorkflowCanvasNode = {
  /** Unique within the layout: `trigger`, `step:<id>`, `end:<from>:<output>` or `missing:<ref>`. */
  id: string
  /** The step id, or `trigger`, `end`, or the unknown reference for a `missing` node. */
  stepId: string
  /** `trigger`, `end`, `missing`, `condition`, `wait`, `issue_action`, `notify` or the action name. */
  kind: string
  x: number
  y: number
  width: number
  height: number
}

export type WorkflowCanvasEdge = {
  from: string
  to: string
  /** The YAML field the edge comes from; `start` for the trigger's edge. */
  output: string
  label: string
  tone: 'normal' | 'failure'
  points: WorkflowCanvasPoint[]
  /** Top left of the label's box. */
  labelAt: WorkflowCanvasPoint
  /** Centre of the insert button. */
  insertAt: WorkflowCanvasPoint
}

export type WorkflowCanvasLayout = {
  nodes: WorkflowCanvasNode[]
  edges: WorkflowCanvasEdge[]
  width: number
  height: number
}

type RawEdge = { from: string; output: string; ref: StepRef; label: string }

const STEP_NODE_PREFIX = 'step:'

export function workflowStepNodeId(stepId: string): string {
  return `${STEP_NODE_PREFIX}${stepId}`
}

/**
 * What a node reports when selected: `trigger`, or a step's bare id. A step named like the trigger
 * reports its node id instead, so selecting one never selects the other.
 */
export function workflowNodeSelectionKey(node: WorkflowCanvasNode): string {
  if (node.id === WORKFLOW_TRIGGER_ID) {
    return WORKFLOW_TRIGGER_ID
  }
  return node.stepId === WORKFLOW_TRIGGER_ID ? node.id : node.stepId
}

/** The id a node id or selection key refers to in the definition: `step:<id>` decodes to `<id>`. */
export function workflowStepIdOfNode(nodeId: string): string {
  return nodeId.startsWith(STEP_NODE_PREFIX) ? nodeId.slice(STEP_NODE_PREFIX.length) : nodeId
}

/** The step a selection key names; the trigger and no selection name none. */
export function workflowSelectedStepId(selected: string | null): string | null {
  if (selected === null || selected === WORKFLOW_TRIGGER_ID) {
    return null
  }
  return workflowStepIdOfNode(selected)
}

/** The selection key for a step, the inverse of `workflowSelectedStepId`. */
export function workflowSelectionKeyOfStep(stepId: string): string {
  return stepId === WORKFLOW_TRIGGER_ID ? workflowStepNodeId(stepId) : stepId
}

/** Whether `selected`, a node id or a selection key, names this node and no other. */
export function workflowNodeIsSelected(node: WorkflowCanvasNode, selected: string | null): boolean {
  return selected !== null && (selected === node.id || selected === workflowNodeSelectionKey(node))
}

function outputLabel(output: string): string {
  return output === 'start' || output === 'next' ? '' : workflowOutputFieldLabel(output)
}

function nodeKind(step: WorkflowStep): string {
  return step.type === 'action' ? step.action : step.type
}

function collectRawEdges(definition: WorkflowDefinition): RawEdge[] {
  const edges: RawEdge[] = [
    {
      from: WORKFLOW_TRIGGER_ID,
      output: 'start',
      ref: definition.start,
      label: ''
    }
  ]
  for (const [stepId, step] of Object.entries(definition.steps)) {
    for (const { field, target } of workflowStepOutputs(step)) {
      edges.push({
        from: workflowStepNodeId(stepId),
        output: field,
        ref: target,
        label: outputLabel(field)
      })
    }
  }
  return edges
}

function appendTo<TKey, TValue>(map: Map<TKey, TValue[]>, key: TKey, value: TValue): void {
  const existing = map.get(key)
  if (existing) {
    existing.push(value)
  } else {
    map.set(key, [value])
  }
}

type Traversal = { order: Map<string, number>; depth: Map<string, number> }

/** Depth is the longest distance from a root; edges that close a loop are ignored so drafts with cycles still lay out. */
function traverse(roots: readonly string[], successors: Map<string, string[]>): Traversal {
  const order = new Map<string, number>()
  const finished = new Set<string>()
  const postorder: string[] = []
  const backEdges = new Set<string>()
  const visit = (id: string): void => {
    order.set(id, order.size)
    for (const next of successors.get(id) ?? []) {
      if (!order.has(next)) {
        visit(next)
      } else if (!finished.has(next)) {
        backEdges.add(`${id}>${next}`)
      }
    }
    finished.add(id)
    postorder.push(id)
  }
  for (const root of roots) {
    if (!order.has(root)) {
      visit(root)
    }
  }
  const depth = new Map<string, number>(postorder.map((id) => [id, 0]))
  for (let index = postorder.length - 1; index >= 0; index -= 1) {
    const id = postorder[index]
    for (const next of successors.get(id) ?? []) {
      if (!backEdges.has(`${id}>${next}`)) {
        depth.set(next, Math.max(depth.get(next) ?? 0, (depth.get(id) ?? 0) + 1))
      }
    }
  }
  return { order, depth }
}

function reachableByMainEdges(
  start: string,
  successors: Map<string, { to: string; failure: boolean }[]>
): Set<string> {
  const seen = new Set<string>()
  const pending = [start]
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (seen.has(next)) {
      continue
    }
    seen.add(next)
    for (const edge of successors.get(next) ?? []) {
      if (!edge.failure) {
        pending.push(edge.to)
      }
    }
  }
  return seen
}

type PlacedNode = WorkflowCanvasNode & { column: number; row: number }

/** `portY` is where this exit leaves its node, so two exits never share their first stretch. */
function routeEdge(from: PlacedNode, to: PlacedNode, portY: number): WorkflowCanvasPoint[] {
  const start = { x: from.x + from.width, y: portY }
  const end = { x: to.x, y: to.y + to.height / 2 }
  const rowTop = (row: number): number => MARGIN_Y + row * (WORKFLOW_NODE_HEIGHT + ROW_GAP)
  if (to.column === from.column + 1) {
    if (start.y === end.y) {
      return [start, end]
    }
    const midX = end.x - BEND_INSET
    return [start, { x: midX, y: start.y }, { x: midX, y: end.y }, end]
  }
  // Long and backward edges travel through the gap between rows, which no node occupies.
  let channelRow = from.row + 1
  if (to.row > from.row) {
    channelRow = to.row
  } else if (to.row < from.row) {
    channelRow = from.row
  }
  const channelY = rowTop(channelRow) - ROW_GAP / 2
  const outX = start.x + COLUMN_GAP - BEND_INSET
  const inX = Math.max(MARGIN_X / 2, end.x - BEND_INSET)
  return [
    start,
    { x: outX, y: start.y },
    { x: outX, y: channelY },
    { x: inX, y: channelY },
    { x: inX, y: end.y },
    end
  ]
}

/**
 * Lays a workflow out left to right: a step's column is its longest distance from the trigger,
 * and rows within a column follow output order with failure paths below the main row. Pure, so
 * the editor can lay out a draft on every keystroke. Every output of the definition becomes
 * exactly one edge; an output that points to `end` gets its own end node, and a reference to a
 * step that does not exist gets a `missing` node so a broken draft still draws.
 */
export function computeWorkflowCanvasLayout(definition: WorkflowDefinition): WorkflowCanvasLayout {
  const rawEdges = collectRawEdges(definition)
  const stepIds = Object.keys(definition.steps)

  const realNodes = new Map<string, { stepId: string; kind: string }>([
    [WORKFLOW_TRIGGER_ID, { stepId: WORKFLOW_TRIGGER_ID, kind: 'trigger' }]
  ])
  for (const stepId of stepIds) {
    realNodes.set(workflowStepNodeId(stepId), {
      stepId,
      kind: nodeKind(definition.steps[stepId])
    })
  }

  const targets = rawEdges.map((edge) => {
    if (edge.ref === WORKFLOW_END_STEP) {
      return `end:${edge.from}:${edge.output}`
    }
    if (Object.hasOwn(definition.steps, edge.ref)) {
      return workflowStepNodeId(edge.ref)
    }
    const missingId = `missing:${edge.ref}`
    realNodes.set(missingId, { stepId: edge.ref, kind: 'missing' })
    return missingId
  })

  const successors = new Map<string, string[]>()
  const tonedSuccessors = new Map<string, { to: string; failure: boolean }[]>()
  rawEdges.forEach((edge, index) => {
    const to = targets[index]
    if (to.startsWith('end:')) {
      return
    }
    appendTo(successors, edge.from, to)
    appendTo(tonedSuccessors, edge.from, { to, failure: FAILURE_OUTPUTS.has(edge.output) })
  })
  const roots = [WORKFLOW_TRIGGER_ID, ...stepIds.map(workflowStepNodeId)]
  const { order, depth } = traverse(roots, successors)
  const mainReach = reachableByMainEdges(WORKFLOW_TRIGGER_ID, tonedSuccessors)

  type Slot = {
    id: string
    stepId: string
    kind: string
    column: number
    below: boolean
    rank: number
  }
  const slots: Slot[] = []
  for (const [id, info] of realNodes) {
    slots.push({
      id,
      ...info,
      column: depth.get(id) ?? 0,
      below: !mainReach.has(id),
      rank: order.get(id) ?? Number.MAX_SAFE_INTEGER
    })
  }
  rawEdges.forEach((edge, index) => {
    const to = targets[index]
    if (!to.startsWith('end:')) {
      return
    }
    const owner = slots.find((slot) => slot.id === edge.from)
    if (!owner) {
      return
    }
    slots.push({
      id: to,
      stepId: WORKFLOW_END_STEP,
      kind: 'end',
      column: owner.column + 1,
      below: owner.below || FAILURE_OUTPUTS.has(edge.output),
      rank: owner.rank + 0.5 + index / 10_000
    })
  })

  const byColumn = new Map<number, Slot[]>()
  for (const slot of slots) {
    appendTo(byColumn, slot.column, slot)
  }
  const placed = new Map<string, PlacedNode>()
  for (const [column, columnSlots] of byColumn) {
    columnSlots.sort((a, b) => Number(a.below) - Number(b.below) || a.rank - b.rank)
    columnSlots.forEach((slot, row) => {
      const isEnd = slot.kind === 'end'
      const height = isEnd ? WORKFLOW_END_NODE_HEIGHT : WORKFLOW_NODE_HEIGHT
      const slotTop = MARGIN_Y + row * (WORKFLOW_NODE_HEIGHT + ROW_GAP)
      placed.set(slot.id, {
        id: slot.id,
        stepId: slot.stepId,
        kind: slot.kind,
        x: MARGIN_X + column * (WORKFLOW_NODE_WIDTH + COLUMN_GAP),
        y: slotTop + (WORKFLOW_NODE_HEIGHT - height) / 2,
        width: isEnd ? WORKFLOW_END_NODE_WIDTH : WORKFLOW_NODE_WIDTH,
        height,
        column,
        row
      })
    })
  }

  const edges: WorkflowCanvasEdge[] = []
  rawEdges.forEach((edge, index) => {
    const from = placed.get(edge.from)
    const to = placed.get(targets[index])
    if (!from || !to) {
      return
    }
    const exits = rawEdges.filter((other) => other.from === edge.from)
    const portY =
      from.y + from.height / 2 + (exits.indexOf(edge) - (exits.length - 1) / 2) * PORT_SPACING
    const startX = from.x + from.width
    edges.push({
      from: from.id,
      to: to.id,
      output: edge.output,
      label: edge.label,
      tone: FAILURE_OUTPUTS.has(edge.output) ? 'failure' : 'normal',
      points: routeEdge(from, to, portY),
      labelAt: { x: startX + 4, y: portY - WORKFLOW_EDGE_LABEL_HEIGHT - 1 },
      insertAt: { x: startX + INSERT_OFFSET, y: portY }
    })
  })

  const nodes: WorkflowCanvasNode[] = [...placed.values()].map((node) => ({
    id: node.id,
    stepId: node.stepId,
    kind: node.kind,
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height
  }))
  const width = Math.max(0, ...nodes.map((node) => node.x + node.width)) + MARGIN_X
  const height =
    Math.max(
      0,
      ...nodes.map((node) => node.y + node.height),
      ...edges.flatMap((edge) => edge.points.map((point) => point.y))
    ) +
    MARGIN_Y / 2
  return { nodes, edges, width, height }
}

/** The zoom that shows as much of the graph as stays readable. */
export function workflowFitScale(viewportWidth: number, contentWidth: number): number {
  return Math.max(MIN_FIT_SCALE, Math.min(1, viewportWidth / contentWidth))
}

/** The point `fraction` (0 to 1) of the way along an edge's path. */
export function workflowEdgePointAt(
  points: readonly WorkflowCanvasPoint[],
  fraction: number
): WorkflowCanvasPoint {
  const lengths = points.slice(1).map((point, index) => {
    const previous = points[index]
    return Math.hypot(point.x - previous.x, point.y - previous.y)
  })
  let remaining = lengths.reduce((sum, length) => sum + length, 0) * fraction
  for (const [index, length] of lengths.entries()) {
    if (remaining <= length) {
      const from = points[index]
      const to = points[index + 1]
      const t = length === 0 ? 0 : remaining / length
      return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t }
    }
    remaining -= length
  }
  return points.at(-1) ?? { x: 0, y: 0 }
}

/** The point halfway along an edge's path. */
export function workflowEdgeMidpoint(points: readonly WorkflowCanvasPoint[]): WorkflowCanvasPoint {
  return workflowEdgePointAt(points, 0.5)
}
