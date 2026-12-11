import React, { useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type {
  PipelineStage,
  PipelineValidationIssue
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { AddStageKind } from './pipeline-library-draft'
import { CENTER_Y, computePipelineCanvasLayout } from './pipeline-canvas-layout'
import { CanvasPill, PipelineCanvasStageNode } from './PipelineCanvasStageNode'
import type { StagePopoverTab } from './StageEditorPopover'

const ADD_STAGE_MENU: readonly {
  kind: AddStageKind
  label: string
  description: string
}[] = [
  { kind: 'standard', label: 'Standard stage', description: 'One session, one gate' },
  {
    kind: 'task-graph',
    label: 'Task graph',
    description:
      'Parallel tasks from a submitted graph, with locks, audit, green-only merges and checkpoints'
  },
  {
    kind: 'review',
    label: 'Review',
    description: 'Lenses in parallel, severity rulings, fix packets'
  },
  {
    kind: 'sdd-preset',
    label: 'SDD preset',
    description:
      'Inserts Task graph + Review, configured like the SDD skill. The two stay independent.'
  }
]

type PipelineCanvasProps = {
  stages: readonly PipelineStage[]
  selectedStageId: string | null
  issuesByStage: ReadonlyMap<string, readonly PipelineValidationIssue[]>
  onSelectStage: (stageId: string, tab: StagePopoverTab) => void
  onAddStage: (kind: AddStageKind) => void
  onMoveSelectedStage?: (direction: -1 | 1) => void
  onRemoveSelectedStage?: () => void
  children?: React.ReactNode
}

type DragState = {
  pointerId: number
  startX: number
  startY: number
  originTx: number
  originTy: number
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
  const [transform, setTransform] = useState({ k: 1, tx: 16, ty: 80 })
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<DragState | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)

  const layout = useMemo(() => computePipelineCanvasLayout(stages), [stages])

  const selectedIndex = stages.findIndex((stage) => stage.id === selectedStageId)

  const fitToView = (): void => {
    const svgWidth = svgRef.current?.clientWidth || 900
    const svgHeight = svgRef.current?.clientHeight || 760
    const nextK = Math.max(0.45, Math.min(1.1, (svgWidth - 32) / Math.max(1, layout.totalWidth)))
    const nextTx =
      layout.totalWidth * nextK <= svgWidth ? (svgWidth - layout.totalWidth * nextK) / 2 : 16
    const nextTy = (svgHeight - layout.totalHeight * nextK) / 2
    setTransform({ k: nextK, tx: nextTx, ty: nextTy })
  }

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (event.target instanceof Element && event.target.closest('[data-canvas-interactive]')) {
      return
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originTx: transform.tx,
      originTy: transform.ty
    }
    setDragging(true)
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }

  const handlePointerMove = (event: React.PointerEvent<SVGSVGElement>): void => {
    const drag = dragRef.current
    if (!drag) {
      return
    }
    setTransform((current) => ({
      ...current,
      tx: drag.originTx + (event.clientX - drag.startX),
      ty: drag.originTy + (event.clientY - drag.startY)
    }))
  }

  const handlePointerUp = (): void => {
    dragRef.current = null
    setDragging(false)
  }

  return (
    <div
      data-slot="pipeline-canvas"
      className="relative flex min-h-[760px] flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background"
      style={{
        backgroundImage:
          'radial-gradient(color-mix(in srgb, var(--muted-foreground) 22%, transparent) 1px, transparent 1px)',
        backgroundSize: '16px 16px'
      }}
    >
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={translate('settings.pipelines.canvas.zoomIn', 'Zoom in')}
          onClick={() => setTransform((c) => ({ ...c, k: Math.min(2, c.k * 1.2) }))}
        >
          +
        </Button>
        <Button
          type="button"
          variant="outline"
          size="xs"
          aria-label={translate('settings.pipelines.canvas.zoomOut', 'Zoom out')}
          onClick={() => setTransform((c) => ({ ...c, k: Math.max(0.35, c.k / 1.2) }))}
        >
          −
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={fitToView}>
          {translate('settings.pipelines.canvas.fit', 'Fit')}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" size="xs">
              <Plus className="size-3" />
              {translate('settings.pipelines.canvas.addStage', 'Stage')}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            {ADD_STAGE_MENU.map((entry) => (
              <React.Fragment key={entry.kind}>
                {entry.kind === 'sdd-preset' ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  className="flex-col items-start gap-0.5"
                  onSelect={() => onAddStage(entry.kind)}
                >
                  <span className="text-sm font-medium">
                    {translate(`settings.pipelines.canvas.addMenu.${entry.kind}`, entry.label)}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {translate(
                      `settings.pipelines.canvas.addMenu.${entry.kind}Description`,
                      entry.description
                    )}
                  </span>
                </DropdownMenuItem>
              </React.Fragment>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        {selectedStageId && onMoveSelectedStage && onRemoveSelectedStage ? (
          <div className="ml-1 flex items-center gap-1 rounded-md border border-border bg-card/90 px-1 py-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={selectedIndex <= 0}
              aria-label={translate(
                'settings.pipelines.canvas.moveStageLeft',
                'Move stage earlier'
              )}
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
              aria-label={translate(
                'settings.pipelines.canvas.removeStage',
                'Remove selected stage'
              )}
              onClick={onRemoveSelectedStage}
            >
              <span className="inline-flex text-destructive">
                <Trash2 className="size-3" />
              </span>
            </Button>
          </div>
        ) : null}
      </div>

      <div className="pointer-events-none absolute top-3 right-3 z-10 hidden items-center gap-3 rounded-md border border-border/60 bg-card/85 px-2.5 py-1 text-2xs text-muted-foreground sm:flex">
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
      </div>

      <svg
        ref={svgRef}
        role="img"
        aria-label={translate(
          'settings.pipelines.canvas.ariaLabel',
          'Pipeline stages from left to right; each gate is a diamond with Yes and No exits.'
        )}
        className={cn(
          'min-h-[760px] w-full flex-1 select-none touch-none',
          dragging ? 'cursor-grabbing' : 'cursor-grab'
        )}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <defs>
          <marker
            id="pipeline-canvas-arrow"
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L8,4 L0,8 z" fill="var(--muted-foreground)" />
          </marker>
        </defs>

        <g transform={`translate(${transform.tx}, ${transform.ty}) scale(${transform.k})`}>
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
            markerEnd="url(#pipeline-canvas-arrow)"
          />
          {layout.prevExitLabel ? (
            <CanvasPill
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
        </g>
      </svg>

      <div className="pointer-events-none absolute bottom-2.5 left-3 z-10 text-2xs text-muted-foreground">
        {translate(
          'settings.pipelines.canvas.hint',
          'Drag to pan · click a stage, gate, or skip path to edit · Esc closes'
        )}
      </div>

      {children}
    </div>
  )
}
