import React, { useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type {
  PipelineStage,
  PipelineValidationIssue,
  StageCast,
  StageGate,
  StageSkipCondition
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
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

type DragState = { pointerId: number; startX: number; startY: number; originTx: number; originTy: number }

const CENTER_Y = 170
const PANEL_HALF_H = 82
const NODE_W = 140
const NODE_H = 46
const DIAMOND_HALF_W = 54
const DIAMOND_HALF_H = 26

function truncateLabel(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function castShortLabel(cast: StageCast | null): string {
  if (!cast) {
    return 'DEFAULT AGENT'
  }
  const suffix = cast.fallbacks.length > 0 ? ` +${cast.fallbacks.length}` : ''
  if (cast.primary.kind === 'rule') {
    return `RULE · ${cast.primary.rule.toUpperCase()}${suffix}`
  }
  const modelPart = cast.primary.model ? ` · ${cast.primary.model}` : ''
  return `${cast.primary.agent.toUpperCase()}${modelPart.toUpperCase()}${suffix}`
}

function gateShortLabel(gate: StageGate): string {
  if (gate.kind === 'evidence') {
    switch (gate.check) {
      case 'test-fails-now':
        return 'Fails now?'
      case 'fails-at-base-passes-now':
        return 'Fails at base?'
      case 'tests-pass':
        return 'Tests pass?'
      case 'draft-pr-open':
        return 'Draft PR open?'
      case 'shell':
        return 'Shell passes?'
    }
  }
  switch (gate.kind) {
    case 'approval':
      return 'You approve?'
    case 'reviewer':
      return 'Verdict PASS?'
    case 'orchestrator':
      return 'Says done?'
  }
}

function gateStrokeColor(kind: StageGate['kind']): string {
  switch (kind) {
    case 'evidence':
      return 'var(--primary)'
    case 'approval':
      return 'var(--agent-question)'
    case 'reviewer':
      return 'var(--foreground)'
    case 'orchestrator':
      return 'var(--muted-foreground)'
  }
}

function skipConditionLabel(condition: StageSkipCondition): string {
  switch (condition.kind) {
    case 'diff-lines-lt':
      return `diff < ${condition.lines} lines`
    case 'changed-files-match':
      return `only ${condition.glob}`
    case 'workspace-kind':
      return 'folder workspace'
    case 'shell':
      return 'shell exits 0'
  }
}

function retryEdgeLabel(stage: PipelineStage): string {
  if (stage.rounds) {
    return `No · ×${stage.rounds.max}`
  }
  if (stage.gate.kind === 'evidence') {
    return `No · ×${stage.gate.attempts}`
  }
  return 'No · retry'
}

function pillWidth(label: string): number {
  return Math.max(32, label.length * 5.8 + 16)
}

function handleInteractiveKeyDown(event: React.KeyboardEvent, action: () => void): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    event.stopPropagation()
    action()
  }
}

function CanvasPill({
  x,
  y,
  label,
  textColor = 'var(--muted-foreground)',
  italic = false
}: {
  x: number
  y: number
  label: string
  textColor?: string
  italic?: boolean
}): React.JSX.Element {
  const width = pillWidth(label)
  return (
    <g>
      <rect x={x - width / 2} y={y - 8} width={width} height={16} rx={8} fill="var(--card)" stroke="var(--border)" />
      <text x={x} y={y + 3.5} textAnchor="middle" fontSize="9.5" fontStyle={italic ? 'italic' : undefined} fill={textColor}>
        {label}
      </text>
    </g>
  )
}

function CanvasNodeBox({
  x,
  kind,
  accentColor,
  topLabel,
  bottomLabel,
  ariaLabel,
  onSelect
}: {
  x: number
  kind: 'work' | 'check' | 'fix' | 'single-agent'
  accentColor: string
  topLabel: string
  bottomLabel: string
  ariaLabel: string
  onSelect: () => void
}): React.JSX.Element {
  return (
    <g
      data-canvas-interactive="true"
      data-node-kind={kind}
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      className="cursor-pointer outline-none"
      onClick={(event) => {
        event.stopPropagation()
        onSelect()
      }}
      onKeyDown={(event) => handleInteractiveKeyDown(event, onSelect)}
    >
      <rect x={x} y={CENTER_Y - NODE_H / 2} width={NODE_W} height={NODE_H} rx={4} fill="var(--card)" stroke="var(--border)" />
      <rect x={x} y={CENTER_Y - NODE_H / 2 + 6} width={3} height={NODE_H - 12} rx={1.5} fill={accentColor} />
      <text x={x + 12} y={CENTER_Y - 5} fontSize="8.5" fontWeight="600" fill="var(--muted-foreground)">
        {truncateLabel(topLabel, 20)}
      </text>
      <text x={x + 12} y={CENTER_Y + 11} fontSize="11.5" fontWeight="600" fill="var(--foreground)">
        {truncateLabel(bottomLabel, 18)}
      </text>
    </g>
  )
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

  const layout = useMemo(() => {
    const briefX = 24
    const briefW = 64
    let prevOutX = briefX + briefW
    let stageX = prevOutX + 56
    let prevExitLabel = ''

    const stageLayouts = stages.map((stage, index) => {
      const isCheckThenFix = stage.rounds?.mode === 'check-then-fix'
      const panelW = isCheckThenFix ? 344 : 176
      const entryX = panelW > 200 ? stageX + 16 : stageX + 18
      const exitX = isCheckThenFix ? stageX + panelW - 16 : entryX + NODE_W
      const diamondX = stageX + panelW + 72
      const item = { stage, index, stageX, panelW, prevOutX, prevExitLabel, entryX, exitX, diamondX }
      prevOutX = diamondX + DIAMOND_HALF_W
      prevExitLabel = stage.handoffApproval ? 'Yes · handoff approval' : 'Yes'
      stageX = diamondX + DIAMOND_HALF_W + 68
      return item
    })

    const doneX = stageLayouts.length > 0 ? stageX - 8 : briefX + briefW + 72
    return { briefX, briefW, stageLayouts, prevOutX, prevExitLabel, doneX, totalWidth: doneX + 88, totalHeight: 340 }
  }, [stages])

  const selectedIndex = stages.findIndex((stage) => stage.id === selectedStageId)

  const fitToView = (): void => {
    const svgWidth = svgRef.current?.clientWidth || 900
    const svgHeight = svgRef.current?.clientHeight || 760
    const nextK = Math.max(0.45, Math.min(1.1, (svgWidth - 32) / Math.max(1, layout.totalWidth)))
    const nextTx = layout.totalWidth * nextK <= svgWidth ? (svgWidth - layout.totalWidth * nextK) / 2 : 16
    const nextTy = (svgHeight - layout.totalHeight * nextK) / 2
    setTransform({ k: nextK, tx: nextTx, ty: nextTy })
  }

  const handlePointerDown = (event: React.PointerEvent<SVGSVGElement>): void => {
    if (event.target instanceof Element && event.target.closest('[data-canvas-interactive]')) {
      return
    }
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originTx: transform.tx, originTy: transform.ty }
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
    setTransform((current) => ({ ...current, tx: drag.originTx + (event.clientX - drag.startX), ty: drag.originTy + (event.clientY - drag.startY) }))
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
        backgroundImage: 'radial-gradient(color-mix(in srgb, var(--muted-foreground) 22%, transparent) 1px, transparent 1px)',
        backgroundSize: '16px 16px'
      }}
    >
      <div className="absolute top-3 left-3 z-10 flex flex-wrap items-center gap-1.5">
        <Button type="button" variant="outline" size="xs" aria-label={translate('settings.pipelines.canvas.zoomIn', 'Zoom in')} onClick={() => setTransform((c) => ({ ...c, k: Math.min(2, c.k * 1.2) }))}>
          +
        </Button>
        <Button type="button" variant="outline" size="xs" aria-label={translate('settings.pipelines.canvas.zoomOut', 'Zoom out')} onClick={() => setTransform((c) => ({ ...c, k: Math.max(0.35, c.k / 1.2) }))}>
          −
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={fitToView}>
          {translate('settings.pipelines.canvas.fit', 'Fit')}
        </Button>
        <Button type="button" variant="outline" size="xs" onClick={onAddStage}>
          <Plus className="size-3" />
          {translate('settings.pipelines.canvas.addStage', 'Stage')}
        </Button>
        {selectedStageId && onMoveSelectedStage && onRemoveSelectedStage ? (
          <div className="ml-1 flex items-center gap-1 rounded-md border border-border bg-card/90 px-1 py-0.5">
            <Button type="button" variant="ghost" size="icon-xs" disabled={selectedIndex <= 0} aria-label={translate('settings.pipelines.canvas.moveStageLeft', 'Move stage earlier')} onClick={() => onMoveSelectedStage(-1)}>
              <ArrowLeft className="size-3" />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" disabled={selectedIndex === -1 || selectedIndex >= stages.length - 1} aria-label={translate('settings.pipelines.canvas.moveStageRight', 'Move stage later')} onClick={() => onMoveSelectedStage(1)}>
              <ArrowRight className="size-3" />
            </Button>
            <Button type="button" variant="ghost" size="icon-xs" disabled={stages.length <= 1} aria-label={translate('settings.pipelines.canvas.removeStage', 'Remove selected stage')} onClick={onRemoveSelectedStage}>
              <span className="inline-flex text-destructive">
                <Trash2 className="size-3" />
              </span>
            </Button>
          </div>
        ) : null}
      </div>

      <div className="pointer-events-none absolute top-3 right-3 z-10 hidden items-center gap-3 rounded-md border border-border/60 bg-card/85 px-2.5 py-1 text-2xs text-muted-foreground sm:flex">
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-1 rounded-full bg-primary" />{translate('settings.pipelines.canvas.legendWork', 'Work')}</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-1 rounded-full" style={{ backgroundColor: 'var(--agent-working)' }} />{translate('settings.pipelines.canvas.legendCheck', 'Check')}</span>
        <span className="flex items-center gap-1"><span className="inline-block h-2.5 w-1 rounded-full" style={{ backgroundColor: 'var(--agent-question)' }} />{translate('settings.pipelines.canvas.legendFix', 'Fix')}</span>
        <span className="h-3 w-px bg-border" />
        <span className="flex items-center gap-1.5"><span className="inline-block size-2 rotate-45 border border-primary" />{translate('settings.pipelines.canvas.legendEvidence', 'Evidence')}</span>
        <span className="flex items-center gap-1.5"><span className="inline-block size-2 rotate-45 border" style={{ borderColor: 'var(--agent-question)' }} />{translate('settings.pipelines.canvas.legendYou', 'You')}</span>
        <span className="flex items-center gap-1.5"><span className="inline-block size-2 rotate-45 border border-foreground" />{translate('settings.pipelines.canvas.legendReviewer', 'Reviewer')}</span>
        <span className="flex items-center gap-1.5"><span className="inline-block size-2 rotate-45 border border-muted-foreground" />{translate('settings.pipelines.canvas.legendOrchestrator', 'Orchestrator')}</span>
      </div>

      <svg
        ref={svgRef}
        role="img"
        aria-label={translate('settings.pipelines.canvas.ariaLabel', 'Pipeline stages from left to right; each gate is a diamond with Yes and No exits.')}
        className={cn('min-h-[760px] w-full flex-1 select-none touch-none', dragging ? 'cursor-grabbing' : 'cursor-grab')}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <defs>
          <marker id="pipeline-canvas-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L8,4 L0,8 z" fill="var(--muted-foreground)" />
          </marker>
        </defs>

        <g transform={`translate(${transform.tx}, ${transform.ty}) scale(${transform.k})`}>
          <g>
            <rect x={layout.briefX} y={CENTER_Y - 14} width={layout.briefW} height={28} rx={14} fill="var(--secondary)" stroke="var(--border)" />
            <text x={layout.briefX + layout.briefW / 2} y={CENTER_Y + 4} textAnchor="middle" fontSize="11" fill="var(--foreground)">Brief</text>
          </g>

          {layout.stageLayouts.map((item) => {
            const { stage, index, stageX, panelW, prevOutX, prevExitLabel, entryX, exitX, diamondX } = item
            const stageIssues = issuesByStage.get(stage.id) ?? []
            const isInvalid = stageIssues.length > 0
            const isSelected = stage.id === selectedStageId
            const panelStroke = isInvalid ? 'var(--destructive)' : isSelected ? 'var(--primary)' : 'var(--border)'
            const panelFill = isInvalid
              ? 'color-mix(in srgb, var(--destructive) 6%, var(--card))'
              : isSelected
                ? 'color-mix(in srgb, var(--primary) 6%, var(--card))'
                : 'color-mix(in srgb, var(--card) 92%, transparent)'
            const errorBadgeLabel = `${stageIssues.length} ${stageIssues.length === 1 ? 'error' : 'errors'}`
            const retryLabel = retryEdgeLabel(stage)
            const stageCenterX = (entryX + exitX) / 2
            const skipText = stage.skipConditions.length > 0 ? `skip if ${stage.skipConditions.map(skipConditionLabel).join(' or ')}` : null

            return (
              <g key={stage.id}>
                <path d={`M${prevOutX},${CENTER_Y} L${entryX},${CENTER_Y}`} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.25" markerEnd="url(#pipeline-canvas-arrow)" />
                {prevExitLabel ? <CanvasPill x={(prevOutX + entryX) / 2} y={CENTER_Y - 14} label={prevExitLabel} /> : null}

                <g
                  data-canvas-interactive="true"
                  data-stage-id={stage.id}
                  data-selected={isSelected ? 'true' : 'false'}
                  data-invalid={isInvalid ? 'true' : 'false'}
                  role="button"
                  tabIndex={0}
                  aria-label={`${index + 1} · ${stage.name}${isInvalid ? `, ${errorBadgeLabel}` : ''}`}
                  className="cursor-pointer outline-none"
                  onClick={() => onSelectStage(stage.id, 'instructions')}
                  onKeyDown={(event) => handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'instructions'))}
                >
                  <rect x={stageX} y={CENTER_Y - PANEL_HALF_H} width={panelW} height={PANEL_HALF_H * 2} rx={8} fill={panelFill} stroke={panelStroke} strokeWidth={isSelected || isInvalid ? 1.5 : 1} />
                  <text x={stageX + 12} y={CENTER_Y - PANEL_HALF_H + 18} fontSize="11.5" fontWeight="600" fill="var(--foreground)">
                    {`${index + 1} · ${truncateLabel(stage.name || stage.id, 18)}`}
                  </text>
                  <text x={stageX + panelW - 12} y={CENTER_Y - PANEL_HALF_H + 18} textAnchor="end" fontSize="10" fill="var(--muted-foreground)">
                    {stage.required ? 'required' : 'optional'}
                  </text>
                  {isInvalid ? (
                    <g>
                      <rect x={stageX + 12} y={CENTER_Y + PANEL_HALF_H - 24} width={pillWidth(errorBadgeLabel)} height={16} rx={8} fill="currentColor" fillOpacity={0.14} className="text-destructive" stroke="var(--color-destructive)" />
                      <text x={stageX + 12 + pillWidth(errorBadgeLabel) / 2} y={CENTER_Y + PANEL_HALF_H - 12.5} textAnchor="middle" fontSize="9.5" fontWeight="600" fill="var(--destructive)">
                        {errorBadgeLabel}
                      </text>
                    </g>
                  ) : null}
                </g>

                {stage.rounds?.mode === 'check-then-fix' ? (
                  <g>
                    <path d={`M${stageX + 16 + NODE_W},${CENTER_Y} L${stageX + panelW - 16 - NODE_W},${CENTER_Y}`} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.2" markerEnd="url(#pipeline-canvas-arrow)" />
                    <path d={`M${stageX + panelW - 16 - NODE_W / 2},${CENTER_Y - NODE_H / 2} C${stageX + panelW - 16 - NODE_W / 2},${CENTER_Y - 54} ${stageX + 16 + NODE_W / 2},${CENTER_Y - 54} ${stageX + 16 + NODE_W / 2},${CENTER_Y - NODE_H / 2 - 2}`} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.2" markerEnd="url(#pipeline-canvas-arrow)" />
                    <g
                      data-canvas-interactive="true"
                      role="button"
                      tabIndex={0}
                      aria-label={`${stage.name} rounds ×${stage.rounds.max}`}
                      className="cursor-pointer outline-none"
                      onClick={(event) => {
                        event.stopPropagation()
                        onSelectStage(stage.id, 'rounds')
                      }}
                      onKeyDown={(event) => handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'rounds'))}
                    >
                      <CanvasPill x={stageX + panelW / 2} y={CENTER_Y - 46} label={`×${stage.rounds.max}${stage.rounds.stopOnNoProgress ? ' · stop on no progress' : ''}`} />
                    </g>
                    <CanvasNodeBox x={stageX + 16} kind="check" accentColor="var(--agent-working)" topLabel={castShortLabel(stage.rounds.check?.cast ?? null)} bottomLabel={stage.rounds.check?.skill ? `Check · ${stage.rounds.check.skill}` : 'Check'} ariaLabel={`${stage.name} check node`} onSelect={() => onSelectStage(stage.id, 'rounds')} />
                    <CanvasNodeBox x={stageX + panelW - 16 - NODE_W} kind="fix" accentColor="var(--agent-question)" topLabel={castShortLabel(stage.rounds.fix?.cast ?? null)} bottomLabel={stage.rounds.fix?.continueSession ? 'Fix · continues' : 'Fix'} ariaLabel={`${stage.name} fix node`} onSelect={() => onSelectStage(stage.id, 'rounds')} />
                  </g>
                ) : stage.rounds?.mode === 'single-agent' ? (
                  <g>
                    <path d={`M${entryX + NODE_W - 22},${CENTER_Y - NODE_H / 2} C${entryX + NODE_W - 22},${CENTER_Y - 52} ${entryX + 22},${CENTER_Y - 52} ${entryX + 22},${CENTER_Y - NODE_H / 2 - 2}`} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.2" markerEnd="url(#pipeline-canvas-arrow)" />
                    <g
                      data-canvas-interactive="true"
                      role="button"
                      tabIndex={0}
                      aria-label={`${stage.name} rounds ×${stage.rounds.max}`}
                      className="cursor-pointer outline-none"
                      onClick={(event) => {
                        event.stopPropagation()
                        onSelectStage(stage.id, 'rounds')
                      }}
                      onKeyDown={(event) => handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'rounds'))}
                    >
                      <CanvasPill x={entryX + NODE_W / 2} y={CENTER_Y - 44} label={`×${stage.rounds.max}`} />
                    </g>
                    <CanvasNodeBox x={entryX} kind="single-agent" accentColor="var(--primary)" topLabel={castShortLabel(stage.rounds.agent?.cast ?? null)} bottomLabel={stage.rounds.agent?.skill || stage.name} ariaLabel={`${stage.name} single-agent rounds node`} onSelect={() => onSelectStage(stage.id, 'rounds')} />
                  </g>
                ) : (
                  <CanvasNodeBox x={entryX} kind="work" accentColor="var(--primary)" topLabel={stage.interactive ? 'INTERACTIVE' : castShortLabel(stage.cast)} bottomLabel={stage.skill || stage.name} ariaLabel={`${stage.name} work node`} onSelect={() => onSelectStage(stage.id, 'instructions')} />
                )}

                <path d={`M${exitX},${CENTER_Y} L${diamondX - DIAMOND_HALF_W},${CENTER_Y}`} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.25" markerEnd="url(#pipeline-canvas-arrow)" />
                <g
                  data-canvas-interactive="true"
                  data-gate-stage-id={stage.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${stage.name} gate: ${gateShortLabel(stage.gate)}`}
                  className="cursor-pointer outline-none"
                  onClick={(event) => {
                    event.stopPropagation()
                    onSelectStage(stage.id, 'gate')
                  }}
                  onKeyDown={(event) => handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'gate'))}
                >
                  <polygon points={`${diamondX - DIAMOND_HALF_W},${CENTER_Y} ${diamondX},${CENTER_Y - DIAMOND_HALF_H} ${diamondX + DIAMOND_HALF_W},${CENTER_Y} ${diamondX},${CENTER_Y + DIAMOND_HALF_H}`} fill="var(--card)" stroke={gateStrokeColor(stage.gate.kind)} strokeWidth="1.4" />
                  <text x={diamondX} y={CENTER_Y + 3.5} textAnchor="middle" fontSize="9.5" fontWeight="500" fill="var(--foreground)">{gateShortLabel(stage.gate)}</text>
                </g>

                <path d={`M${diamondX},${CENTER_Y + DIAMOND_HALF_H} L${diamondX},${CENTER_Y + 54} L${stageCenterX},${CENTER_Y + 54} L${stageCenterX},${CENTER_Y + NODE_H / 2 + 2}`} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.2" markerEnd="url(#pipeline-canvas-arrow)" />
                <CanvasPill x={(diamondX + stageCenterX) / 2} y={CENTER_Y + 54} label={retryLabel} textColor="var(--agent-question-text)" />

                {skipText ? (
                  <g
                    data-canvas-interactive="true"
                    data-skip-stage-id={stage.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`${stage.name} skip condition: ${skipText}`}
                    className="cursor-pointer outline-none"
                    onClick={(event) => {
                      event.stopPropagation()
                      onSelectStage(stage.id, 'skip')
                    }}
                    onKeyDown={(event) => handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'skip'))}
                  >
                    <path d={`M${stageX - 18},${CENTER_Y} C${stageX - 18},${CENTER_Y - 122} ${diamondX + DIAMOND_HALF_W + 18},${CENTER_Y - 122} ${diamondX + DIAMOND_HALF_W + 18},${CENTER_Y - 2}`} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.2" strokeDasharray="4 4" markerEnd="url(#pipeline-canvas-arrow)" />
                    <CanvasPill x={(stageX + diamondX + DIAMOND_HALF_W) / 2} y={CENTER_Y - 100} label={skipText} italic />
                  </g>
                ) : null}
              </g>
            )
          })}

          <path d={`M${layout.prevOutX},${CENTER_Y} L${layout.doneX},${CENTER_Y}`} fill="none" stroke="var(--muted-foreground)" strokeWidth="1.25" markerEnd="url(#pipeline-canvas-arrow)" />
          {layout.prevExitLabel ? <CanvasPill x={(layout.prevOutX + layout.doneX) / 2} y={CENTER_Y - 14} label={layout.prevExitLabel} /> : null}
          <g>
            <rect x={layout.doneX} y={CENTER_Y - 14} width={64} height={28} rx={14} fill="var(--secondary)" stroke="var(--border)" />
            <text x={layout.doneX + 32} y={CENTER_Y + 4} textAnchor="middle" fontSize="11" fill="var(--foreground)">Done</text>
          </g>
        </g>
      </svg>

      <div className="pointer-events-none absolute bottom-2.5 left-3 z-10 text-2xs text-muted-foreground">
        {translate('settings.pipelines.canvas.hint', 'Drag to pan · click a stage, gate, or skip path to edit · Esc closes')}
      </div>

      {children}
    </div>
  )
}
