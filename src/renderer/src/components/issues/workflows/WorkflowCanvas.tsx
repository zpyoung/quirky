import React, { useMemo } from 'react'
import { GitBranch } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { FlowCanvas } from '../../flow-canvas/FlowCanvas'
import { FlowCanvasPill } from '../../flow-canvas/FlowCanvasPill'
import { FlowNodeBox, type FlowNodeStatus } from '../../flow-canvas/FlowNodeBox'
import { FLOW_CANVAS_ARROW_MARKER_END, truncateLabel } from '../../flow-canvas/flow-canvas-geometry'
import type { WorkflowDefinition } from '../../../../../shared/issues/workflows/workflow-types'
import {
  computeWorkflowCanvasLayout,
  workflowEdgePointAt,
  workflowNodeIsSelected,
  workflowNodeSelectionKey,
  type WorkflowCanvasEdge,
  type WorkflowCanvasNode
} from './workflow-canvas-layout'
import {
  WORKFLOW_TRIGGER_ID,
  workflowKindLabel,
  workflowStepKindLine,
  workflowStepSummary,
  type WorkflowEdgeRef,
  type WorkflowPaletteKind
} from './workflow-editor-model'
import { WorkflowNodePalette } from './WorkflowNodePalette'

const KIND_ACCENT: Record<string, string> = {
  trigger: 'var(--primary)',
  condition: 'var(--agent-question)',
  wait: 'var(--muted-foreground)',
  issue_action: 'var(--agent-done)',
  notify: 'var(--status-info)'
}
const START_WORK_ACCENT = 'var(--agent-working)'
const INSERT_BUTTON_SIZE = 20
const INSERT_POSITION = 0.62

function accentFor(kind: string): string {
  return KIND_ACCENT[kind] ?? START_WORK_ACCENT
}

export type WorkflowCanvasProps = {
  definition: WorkflowDefinition
  /** `trigger`, a step id, or a node id; a step named `trigger` is selected by its node id. */
  selectedNodeId?: string | null
  /** Steps the editor reports problems for; outlined in the destructive color. */
  problemStepIds?: ReadonlySet<string>
  /** A run's outcome per step id, for the read-only run view. */
  nodeStatus?: ReadonlyMap<string, FlowNodeStatus>
  /** A dry run's path; nodes and edges off it fade. Omit when not testing. */
  path?: readonly { stepId: string; output: string }[] | null
  readOnly?: boolean
  /** False for a folder project, which has no unmerged branches to wait for. */
  showBranchGuard?: boolean
  /** False for an Also runs workflow, so start-work node types are disabled in the + insert palette. */
  claimsIssue?: boolean
  onSelectNode?: (nodeId: string) => void
  onInsertStep?: (edge: WorkflowEdgeRef, kind: WorkflowPaletteKind) => void
  toolbar?: React.ReactNode
  dock?: React.ReactNode
}

function stepIdOfNode(nodeId: string): string {
  return nodeId.startsWith('step:') ? nodeId.slice('step:'.length) : nodeId
}

function edgeIsHot(edge: WorkflowCanvasEdge, path: WorkflowCanvasProps['path']): boolean {
  if (!path) {
    return true
  }
  if (edge.from === WORKFLOW_TRIGGER_ID) {
    return path.length > 0
  }
  const stepId = stepIdOfNode(edge.from)
  return path.some((entry) => entry.stepId === stepId && entry.output === edge.output)
}

function nodeIsOnPath(
  node: WorkflowCanvasNode,
  edges: readonly WorkflowCanvasEdge[],
  path: WorkflowCanvasProps['path']
): boolean {
  if (!path) {
    return true
  }
  if (node.id === WORKFLOW_TRIGGER_ID) {
    return true
  }
  if (node.kind === 'end' || node.kind === 'missing') {
    return edges.some((edge) => edge.to === node.id && edgeIsHot(edge, path))
  }
  return path.some((entry) => entry.stepId === node.stepId)
}

function pointsToPath(points: readonly { x: number; y: number }[]): string {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`).join(' ')
}

function EndNode({
  node,
  dimmed
}: {
  node: WorkflowCanvasNode
  dimmed: boolean
}): React.JSX.Element {
  return (
    <g data-node-kind="end" opacity={dimmed ? 0.45 : undefined}>
      <rect
        x={node.x}
        y={node.y}
        width={node.width}
        height={node.height}
        rx={node.height / 2}
        fill="var(--secondary)"
        stroke="var(--border)"
      />
      <text
        x={node.x + node.width / 2}
        y={node.y + node.height / 2 + 4}
        textAnchor="middle"
        fontSize="11"
        fill="var(--foreground)"
      >
        {workflowKindLabel('end')}
      </text>
    </g>
  )
}

function MissingNode({ node }: { node: WorkflowCanvasNode }): React.JSX.Element {
  const label = translate('issues.workflows.canvas.unknownStep', 'No step "{{step}}"', {
    step: node.stepId
  })
  return (
    <g data-node-kind="missing" role="img" aria-label={label}>
      <rect
        x={node.x}
        y={node.y}
        width={node.width}
        height={node.height}
        rx={4}
        fill="color-mix(in srgb, var(--destructive) 8%, var(--card))"
        stroke="var(--destructive)"
        strokeDasharray="4 3"
      />
      <text
        x={node.x + 12}
        y={node.y + node.height / 2 + 4}
        fontSize="11"
        fontWeight="600"
        fill="var(--destructive)"
      >
        {truncateLabel(label, 22)}
      </text>
    </g>
  )
}

function BranchGuardBadge({ node }: { node: WorkflowCanvasNode }): React.JSX.Element {
  const label = translate('issues.workflows.canvas.branchGuard', 'Waits for unmerged branches')
  const width = 178
  return (
    <g data-slot="workflow-branch-guard" role="img" aria-label={label}>
      <rect
        x={node.x}
        y={node.y + node.height + 8}
        width={width}
        height={20}
        rx={10}
        fill="var(--card)"
        stroke="var(--border)"
      />
      <GitBranch
        x={node.x + 8}
        y={node.y + node.height + 12}
        width={12}
        height={12}
        color="var(--muted-foreground)"
      />
      <text
        x={node.x + 25}
        y={node.y + node.height + 22}
        fontSize="9.5"
        fill="var(--muted-foreground)"
      >
        {label}
      </text>
    </g>
  )
}

/**
 * The workflow drawn as a graph: trigger, steps and end nodes joined by labeled outputs, with
 * failure paths dashed in the destructive color. Editable unless `readOnly`.
 */
export function WorkflowCanvas({
  definition,
  selectedNodeId = null,
  problemStepIds,
  nodeStatus,
  path = null,
  readOnly = false,
  showBranchGuard = false,
  claimsIssue = true,
  onSelectNode,
  onInsertStep,
  toolbar,
  dock
}: WorkflowCanvasProps): React.JSX.Element {
  const layout = useMemo(() => computeWorkflowCanvasLayout(definition), [definition])

  const renderNode = (node: WorkflowCanvasNode): React.JSX.Element | null => {
    const dimmed = !nodeIsOnPath(node, layout.edges, path)
    if (node.kind === 'end') {
      return <EndNode key={node.id} node={node} dimmed={dimmed} />
    }
    if (node.kind === 'missing') {
      return <MissingNode key={node.id} node={node} />
    }
    const isTrigger = node.id === WORKFLOW_TRIGGER_ID
    const step = isTrigger ? undefined : definition.steps[node.stepId]
    if (!isTrigger && !step) {
      return null
    }
    const selectionKey = workflowNodeSelectionKey(node)
    const topLabel = step ? workflowStepKindLine(step) : workflowKindLabel('trigger')
    const bottomLabel = step
      ? workflowStepSummary(step)
      : translate('issues.workflows.canvas.triggerSummary', 'Issue starts matching')
    const isSelected = workflowNodeIsSelected(node, selectedNodeId)
    const hasProblem = !isTrigger && problemStepIds?.has(node.stepId) === true
    return (
      <g key={node.id}>
        {isSelected || hasProblem ? (
          <rect
            x={node.x - 3}
            y={node.y - 3}
            width={node.width + 6}
            height={node.height + 6}
            rx={7}
            fill="none"
            stroke={hasProblem ? 'var(--destructive)' : 'var(--primary)'}
            strokeWidth={2}
            data-selected={isSelected ? 'true' : undefined}
            data-invalid={hasProblem ? 'true' : undefined}
          />
        ) : null}
        <FlowNodeBox
          x={node.x}
          y={node.y}
          width={node.width}
          height={node.height}
          kind={node.kind}
          accentColor={accentFor(node.kind === 'trigger' ? 'trigger' : (step?.type ?? node.kind))}
          topLabel={topLabel}
          bottomLabel={bottomLabel}
          ariaLabel={`${topLabel}: ${bottomLabel}`}
          onSelect={onSelectNode ? () => onSelectNode(selectionKey) : undefined}
          status={isTrigger ? undefined : nodeStatus?.get(node.stepId)}
          dimmed={dimmed}
        />
      </g>
    )
  }

  const triggerNode = layout.nodes.find((node) => node.id === WORKFLOW_TRIGGER_ID)
  const insertLabel = translate('issues.workflows.canvas.insertStep', 'Insert a step here')

  return (
    <FlowCanvas
      slot="workflow-canvas"
      contentWidth={layout.width}
      contentHeight={layout.height}
      readOnly={readOnly}
      toolbar={toolbar}
      dock={dock}
      ariaLabel={translate(
        'issues.workflows.canvas.ariaLabel',
        'Workflow steps from left to right; each output leads to the next step or to the end.'
      )}
      hint={
        readOnly
          ? undefined
          : translate(
              'issues.workflows.canvas.hint',
              'Drag to pan · click a node to edit it · + inserts a step on a line'
            )
      }
    >
      {layout.edges.map((edge) => {
        const failure = edge.tone === 'failure'
        const hot = edgeIsHot(edge, path)
        const start = edge.points[0]
        const insertAt = workflowEdgePointAt(edge.points, INSERT_POSITION)
        return (
          <g
            key={`${edge.from}/${edge.output}`}
            data-edge-output={edge.output}
            data-tone={edge.tone}
            opacity={hot ? undefined : 0.35}
          >
            <path
              d={pointsToPath(edge.points)}
              fill="none"
              stroke={failure ? 'var(--destructive)' : 'var(--muted-foreground)'}
              strokeWidth={hot && path ? 2 : 1.25}
              strokeDasharray={failure ? '5 4' : undefined}
              markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
            />
            {edge.label ? (
              <FlowCanvasPill
                x={start.x + 4 + (edge.label.length * 5.8 + 16) / 2}
                y={start.y - 12}
                label={edge.label}
                textColor={failure ? 'var(--destructive)' : undefined}
              />
            ) : null}
            {!readOnly && onInsertStep ? (
              <foreignObject
                x={insertAt.x - INSERT_BUTTON_SIZE / 2}
                y={insertAt.y - INSERT_BUTTON_SIZE / 2}
                width={INSERT_BUTTON_SIZE}
                height={INSERT_BUTTON_SIZE}
                data-canvas-interactive="true"
              >
                <WorkflowNodePalette
                  claimsIssue={claimsIssue}
                  onPick={(kind) =>
                    onInsertStep(
                      {
                        from: stepIdOfNode(edge.from),
                        output: edge.output
                      },
                      kind
                    )
                  }
                >
                  <button
                    type="button"
                    aria-label={insertLabel}
                    className="flex size-5 items-center justify-center rounded-full border border-border bg-card text-xs leading-none text-muted-foreground hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    +
                  </button>
                </WorkflowNodePalette>
              </foreignObject>
            ) : null}
          </g>
        )
      })}
      {layout.nodes.map(renderNode)}
      {showBranchGuard && triggerNode ? <BranchGuardBadge node={triggerNode} /> : null}
    </FlowCanvas>
  )
}
