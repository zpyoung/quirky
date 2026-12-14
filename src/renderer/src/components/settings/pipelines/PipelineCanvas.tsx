import React, { useMemo } from 'react'
import { ArrowLeft, ArrowRight, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import { FlowCanvas } from '../../flow-canvas/FlowCanvas'
import { FlowCanvasPill } from '../../flow-canvas/FlowCanvasPill'
import { FLOW_CANVAS_ARROW_MARKER_END } from '../../flow-canvas/flow-canvas-geometry'
import { CENTER_Y, computePipelineCanvasLayout } from './pipeline-canvas-layout'
import { PipelineCanvasStageNode } from './PipelineCanvasStageNode'
import type { StagePopoverTab } from './StageEditorPopover'

type PipelineCanvasProps = {
  stages: readonly PipelineStage[]
  selectedStageId: string | null
  issuesByStage: ReadonlyMap<string, readonly PipelineValidationIssue[]>
  onSelectStage: (stageId: string, tab: StagePopoverTab) => void
  onAddStage: () => void
  onMoveSelectedStage?: (direction: -1 | 1) => void
  onRemoveSelectedStage?: () => void
  children?: React.ReactNode
}

export function PipelineCanvas({
  stages,
  selectedStageId,
  issuesByStage,
  onSelectStage,
  onAddStage,
  onMoveSelectedStage,
  onRemoveSelectedStage,
  children
}: PipelineCanvasProps): React.JSX.Element {
  const layout = useMemo(() => computePipelineCanvasLayout(stages), [stages])

  const selectedIndex = stages.findIndex((stage) => stage.id === selectedStageId)

  const toolbar = (
    <>
      <Button type="button" variant="outline" size="xs" onClick={onAddStage}>
        <Plus className="size-3" />
        {translate('settings.pipelines.canvas.addStage', 'Stage')}
      </Button>
      {selectedStageId && onMoveSelectedStage && onRemoveSelectedStage ? (
        <div className="ml-1 flex items-center gap-1 rounded-md border border-border bg-card/90 px-1 py-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={selectedIndex <= 0}
            aria-label={translate('settings.pipelines.canvas.moveStageLeft', 'Move stage earlier')}
            onClick={() => onMoveSelectedStage(-1)}
          >
            <ArrowLeft className="size-3" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={selectedIndex === -1 || selectedIndex >= stages.length - 1}
            aria-label={translate('settings.pipelines.canvas.moveStageRight', 'Move stage later')}
            onClick={() => onMoveSelectedStage(1)}
          >
            <ArrowRight className="size-3" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={stages.length <= 1}
            aria-label={translate('settings.pipelines.canvas.removeStage', 'Remove selected stage')}
            onClick={onRemoveSelectedStage}
          >
            <span className="inline-flex text-destructive">
              <Trash2 className="size-3" />
            </span>
          </Button>
        </div>
      ) : null}
    </>
  )

  const legend = (
    <>
      <span className="flex items-center gap-1">
        <span className="inline-block h-2.5 w-1 rounded-full bg-primary" />
        {translate('settings.pipelines.canvas.legendWork', 'Work')}
      </span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-2.5 w-1 rounded-full"
          style={{ backgroundColor: 'var(--agent-working)' }}
        />
        {translate('settings.pipelines.canvas.legendCheck', 'Check')}
      </span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-2.5 w-1 rounded-full"
          style={{ backgroundColor: 'var(--agent-question)' }}
        />
        {translate('settings.pipelines.canvas.legendFix', 'Fix')}
      </span>
      <span className="h-3 w-px bg-border" />
      <span className="flex items-center gap-1.5">
        <span className="inline-block size-2 rotate-45 border border-primary" />
        {translate('settings.pipelines.canvas.legendEvidence', 'Evidence')}
      </span>
      <span className="flex items-center gap-1.5">
        <span
          className="inline-block size-2 rotate-45 border"
          style={{ borderColor: 'var(--agent-question)' }}
        />
        {translate('settings.pipelines.canvas.legendYou', 'You')}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-block size-2 rotate-45 border border-foreground" />
        {translate('settings.pipelines.canvas.legendReviewer', 'Reviewer')}
      </span>
      <span className="flex items-center gap-1.5">
        <span className="inline-block size-2 rotate-45 border border-muted-foreground" />
        {translate('settings.pipelines.canvas.legendOrchestrator', 'Orchestrator')}
      </span>
    </>
  )

  return (
    <FlowCanvas
      slot="pipeline-canvas"
      contentWidth={layout.totalWidth}
      contentHeight={layout.totalHeight}
      toolbar={toolbar}
      legend={legend}
      hint={translate(
        'settings.pipelines.canvas.hint',
        'Drag to pan · click a stage, gate, or skip path to edit · Esc closes'
      )}
      ariaLabel={translate(
        'settings.pipelines.canvas.ariaLabel',
        'Pipeline stages from left to right; each gate is a diamond with Yes and No exits.'
      )}
      dock={children}
    >
      <g>
        <rect
          x={layout.briefX}
          y={CENTER_Y - 14}
          width={layout.briefW}
          height={28}
          rx={14}
          fill="var(--secondary)"
          stroke="var(--border)"
        />
        <text
          x={layout.briefX + layout.briefW / 2}
          y={CENTER_Y + 4}
          textAnchor="middle"
          fontSize="11"
          fill="var(--foreground)"
        >
          {translate('auto.components.settings.pipelines.PipelineCanvas.1ad3d25465', 'Brief')}
        </text>
      </g>

      {layout.stageLayouts.map((item) => (
        <PipelineCanvasStageNode
          key={item.stage.id}
          item={item}
          isSelected={item.stage.id === selectedStageId}
          stageIssues={issuesByStage.get(item.stage.id) ?? []}
          onSelectStage={onSelectStage}
        />
      ))}

      <path
        d={`M${layout.prevOutX},${CENTER_Y} L${layout.doneX},${CENTER_Y}`}
        fill="none"
        stroke="var(--muted-foreground)"
        strokeWidth="1.25"
        markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
      />
      {layout.prevExitLabel ? (
        <FlowCanvasPill
          x={(layout.prevOutX + layout.doneX) / 2}
          y={CENTER_Y - 14}
          label={layout.prevExitLabel}
        />
      ) : null}
      <g>
        <rect
          x={layout.doneX}
          y={CENTER_Y - 14}
          width={64}
          height={28}
          rx={14}
          fill="var(--secondary)"
          stroke="var(--border)"
        />
        <text
          x={layout.doneX + 32}
          y={CENTER_Y + 4}
          textAnchor="middle"
          fontSize="11"
          fill="var(--foreground)"
        >
          {translate('auto.components.settings.pipelines.PipelineCanvas.21673afc3e', 'Done')}
        </text>
      </g>
    </FlowCanvas>
  )
}
