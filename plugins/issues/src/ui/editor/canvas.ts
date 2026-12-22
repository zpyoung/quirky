import { element, button } from '../controls.js'
import type { WorkflowDefinition } from '../../workflows/workflow-types'
import {
  computeWorkflowCanvasLayout,
  workflowEdgePointAt,
  workflowNodeIsSelected,
  workflowNodeSelectionKey,
  workflowStepIdOfNode,
  type WorkflowCanvasEdge,
  type WorkflowCanvasNode
} from './canvas-layout'
import {
  WORKFLOW_TRIGGER_ID,
  workflowKindLabel,
  workflowOutputFieldLabel,
  workflowStepKindLine,
  workflowStepSummary,
  type WorkflowEdgeRef
} from './editor-model'
import { uniqueId } from './dom'
import { t } from './editor-text'
import { runStatusBadge, type RunNodeStatus } from './run-status'

const SVG = 'http://www.w3.org/2000/svg'
const ZOOM_MIN = 0.4
const ZOOM_MAX = 1.5
const INSERT_POSITION = 0.62

/** Where the reader has panned and zoomed to; kept by the caller so a redraw does not jump. */
export type CanvasView = { zoom: number | null; left: number; top: number }
export const newCanvasView = (): CanvasView => ({ zoom: null, left: 0, top: 0 })

export type CanvasProps = {
  definition: WorkflowDefinition
  view: CanvasView
  selected: string | null
  problemStepIds?: ReadonlySet<string>
  nodeStatus?: ReadonlyMap<string, RunNodeStatus>
  /** A dry run's path; nodes and edges off it fade. */
  path?: readonly { stepId: string; output: string }[] | null
  onSelect: (key: string) => void
  onInsert?: (edge: WorkflowEdgeRef) => void
  onRemove?: (stepId: string) => void
}

type Path = NonNullable<CanvasProps['path']>

function edgeIsHot(edge: WorkflowCanvasEdge, path: Path | null): boolean {
  if (!path) {
    return true
  }
  if (edge.from === WORKFLOW_TRIGGER_ID) {
    return path.length > 0
  }
  const stepId = workflowStepIdOfNode(edge.from)
  return path.some((entry) => entry.stepId === stepId && entry.output === edge.output)
}

function nodeIsOnPath(
  node: WorkflowCanvasNode,
  edges: readonly WorkflowCanvasEdge[],
  path: Path | null
): boolean {
  if (!path || node.id === WORKFLOW_TRIGGER_ID) {
    return true
  }
  if (node.kind === 'end' || node.kind === 'missing') {
    return edges.some((edge) => edge.to === node.id && edgeIsHot(edge, path))
  }
  return path.some((entry) => entry.stepId === node.stepId)
}

function svg(tag: string, attributes: Record<string, string>): SVGElement {
  const node = document.createElementNS(SVG, tag)
  for (const [key, value] of Object.entries(attributes)) {
    node.setAttribute(key, value)
  }
  return node
}

function edgeLayer(
  edges: readonly WorkflowCanvasEdge[],
  width: number,
  height: number,
  path: Path | null
): SVGElement {
  const arrow = uniqueId('wf-arrow')
  const layer = svg('svg', {
    width: String(width),
    height: String(height),
    'aria-hidden': 'true'
  })
  const marker = svg('marker', {
    id: arrow,
    viewBox: '0 0 8 8',
    refX: '7',
    refY: '4',
    markerWidth: '7',
    markerHeight: '7',
    orient: 'auto'
  })
  marker.append(svg('path', { d: 'M0,0L8,4L0,8z', class: 'wf-arrow' }))
  const defs = svg('defs', {})
  defs.append(marker)
  layer.append(defs)
  for (const edge of edges) {
    const hot = edgeIsHot(edge, path)
    layer.append(
      svg('path', {
        d: edge.points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' '),
        class: `wf-edge ${edge.tone}${hot ? (path ? ' hot' : '') : ' faded'}`,
        'marker-end': `url(#${arrow})`
      })
    )
  }
  return layer
}

function place(node: HTMLElement, x: number, y: number): HTMLElement {
  node.style.left = `${x}px`
  node.style.top = `${y}px`
  return node
}

/** Arrow keys follow the graph: along connections sideways, down a column vertically. */
function neighbour(
  nodes: readonly WorkflowCanvasNode[],
  edges: readonly WorkflowCanvasEdge[],
  from: WorkflowCanvasNode,
  key: string
): string | undefined {
  const real = (id: string) =>
    nodes.find((node) => node.id === id && node.kind !== 'end' && node.kind !== 'missing')?.id
  if (key === 'ArrowRight' || key === 'ArrowLeft') {
    const linked = edges.flatMap((edge) => {
      if (key === 'ArrowRight') {
        return edge.from === from.id ? [edge.to] : []
      }
      return edge.to === from.id ? [edge.from] : []
    })
    return linked.map(real).find(Boolean)
  }
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const column = nodes
      .filter((node) => node.x === from.x && real(node.id))
      .sort((a, b) => a.y - b.y)
    const at = column.findIndex((node) => node.id === from.id)
    return column[at + (key === 'ArrowDown' ? 1 : -1)]?.id
  }
  return undefined
}

/** The workflow drawn as a graph. Nodes are buttons; the lines are decoration for them. */
export function workflowCanvas(props: CanvasProps): HTMLElement {
  const { definition, view, path = null } = props
  const layout = computeWorkflowCanvasLayout(definition)
  const content: HTMLElement = element('div', { class: 'wf-content' })
  content.style.width = `${layout.width}px`
  content.style.height = `${layout.height}px`
  content.append(edgeLayer(layout.edges, layout.width, layout.height, path))
  const stage = element('div', { class: 'wf-stage' }, content)
  const viewport = element(
    'div',
    {
      class: 'wf-viewport',
      role: 'group',
      tabindex: '0',
      'aria-label': t('Workflow steps from left to right. Arrow keys move between steps.')
    },
    stage
  )

  for (const edge of layout.edges) {
    const start = edge.points[0]
    if (edge.label && start) {
      const label = element('span', { class: `wf-label ${edge.tone}`, 'aria-hidden': 'true' })
      label.textContent = edge.label
      content.append(place(label, start.x + 6, start.y - 20))
    }
    if (props.onInsert) {
      const at = workflowEdgePointAt(edge.points, INSERT_POSITION)
      const from = workflowStepIdOfNode(edge.from)
      const insert = button('+', () => props.onInsert?.({ from, output: edge.output }), 'wf-insert')
      insert.setAttribute(
        'aria-label',
        t('Insert a step after {step} ({output})', {
          step: edge.from === WORKFLOW_TRIGGER_ID ? workflowKindLabel('trigger') : from,
          output: workflowOutputFieldLabel(edge.output)
        })
      )
      insert.dataset.focus = `insert:${edge.from}:${edge.output}`
      content.append(place(insert, at.x, at.y))
    }
  }

  for (const node of layout.nodes) {
    const faded = nodeIsOnPath(node, layout.edges, path) ? '' : ' faded'
    if (node.kind === 'end' || node.kind === 'missing') {
      const marker = element('div', { class: `wf-${node.kind}${faded}`, 'aria-hidden': 'true' })
      marker.textContent =
        node.kind === 'end'
          ? workflowKindLabel('end')
          : t('No step "{step}"', { step: node.stepId })
      marker.style.width = `${node.width}px`
      marker.style.height = `${node.height}px`
      content.append(place(marker, node.x, node.y))
      continue
    }
    const trigger = node.id === WORKFLOW_TRIGGER_ID
    const step = trigger ? undefined : definition.steps[node.stepId]
    const top = step ? workflowStepKindLine(step) : workflowKindLabel('trigger')
    const bottom = step ? workflowStepSummary(step) : t('Issue starts matching')
    const status = trigger ? undefined : props.nodeStatus?.get(node.stepId)
    const badge = status ? runStatusBadge(status) : null
    const problem = !trigger && props.problemStepIds?.has(node.stepId) === true
    const key = workflowNodeSelectionKey(node)
    const box = button(
      [
        element('small', {}, badge ? `${badge.icon} ${top}` : top),
        element('strong', {}, bottom),
        badge && element('small', {}, badge.label),
        problem && element('small', { class: 'wf-error' }, t('Has a problem'))
      ],
      () => props.onSelect(key),
      `wf-node ${trigger ? 'trigger' : ''} ${status ?? ''}${problem ? ' invalid' : ''}${faded}`
    )
    box.setAttribute(
      'aria-label',
      [trigger ? '' : node.stepId, top, bottom, badge?.label, problem ? t('Has a problem') : '']
        .filter(Boolean)
        .join(', ')
    )
    box.setAttribute('aria-pressed', String(workflowNodeIsSelected(node, props.selected)))
    box.dataset.node = node.id
    box.dataset.focus = `node:${node.id}`
    box.style.width = `${node.width}px`
    box.style.minHeight = `${node.height}px`
    box.addEventListener('keydown', (event: KeyboardEvent) => {
      if ((event.key === 'Delete' || event.key === 'Backspace') && step && props.onRemove) {
        event.preventDefault()
        props.onRemove(node.stepId)
        return
      }
      const next = neighbour(layout.nodes, layout.edges, node, event.key)
      if (next) {
        event.preventDefault()
        content.querySelector<HTMLElement>(`[data-node="${CSS.escape(next)}"]`)?.focus()
      }
    })
    content.append(place(box, node.x, node.y))
  }

  const scale = (zoom: number): void => {
    content.style.transform = `scale(${zoom})`
    stage.style.width = `${layout.width * zoom}px`
    stage.style.height = `${layout.height * zoom}px`
  }
  const zoomTo = (zoom: number): void => {
    view.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom))
    scale(view.zoom)
  }
  const fit = (): void => zoomTo(Math.min(1, viewport.clientWidth / layout.width))
  scale(view.zoom ?? 1)
  viewport.addEventListener('scroll', () => {
    view.left = viewport.scrollLeft
    view.top = viewport.scrollTop
  })
  let drag: { x: number; y: number } | null = null
  viewport.addEventListener('pointerdown', (event: PointerEvent) => {
    const onButton = event.target instanceof Element && event.target.closest('button')
    if (event.pointerType === 'mouse' && !onButton) {
      drag = { x: event.clientX + viewport.scrollLeft, y: event.clientY + viewport.scrollTop }
      viewport.setPointerCapture(event.pointerId)
    }
  })
  viewport.addEventListener('pointermove', (event: PointerEvent) => {
    if (drag) {
      viewport.scrollLeft = drag.x - event.clientX
      viewport.scrollTop = drag.y - event.clientY
    }
  })
  viewport.addEventListener('pointerup', () => {
    drag = null
  })
  // the page is attached some time after this is built, and fitting needs a measured width
  const attached = new ResizeObserver(() => {
    if (viewport.clientWidth === 0) {
      return
    }
    attached.disconnect()
    if (view.zoom === null) {
      fit()
    }
    viewport.scrollLeft = view.left
    viewport.scrollTop = view.top
  })
  attached.observe(viewport)

  const control = (text: string, label: string, action: () => void): HTMLElement => {
    const node = button(text, action)
    node.setAttribute('aria-label', label)
    return node
  }
  return element(
    'div',
    { class: 'wf-canvas' },
    element(
      'div',
      { class: 'actions wf-zoom' },
      control('−', t('Zoom out'), () => zoomTo((view.zoom ?? 1) - 0.1)),
      control('+', t('Zoom in'), () => zoomTo((view.zoom ?? 1) + 0.1)),
      button(t('Zoom to fit'), () => {
        fit()
        viewport.scrollLeft = 0
        viewport.scrollTop = 0
      })
    ),
    viewport
  )
}
