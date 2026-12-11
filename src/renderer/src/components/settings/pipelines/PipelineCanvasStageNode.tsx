import React from 'react'
import type { PipelineValidationIssue } from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import {
  CENTER_Y,
  DIAMOND_HALF_H,
  DIAMOND_HALF_W,
  NODE_H,
  NODE_W,
  PANEL_HALF_H,
  castShortLabel,
  gateShortLabel,
  gateStrokeColor,
  handleInteractiveKeyDown,
  pillWidth,
  retryEdgeLabel,
  skipConditionLabel,
  truncateLabel,
  type PipelineStageLayout
} from './pipeline-canvas-layout'
import { stageKindNodeLabels } from './pipeline-canvas-kind-labels'
import type { StagePopoverTab } from './StageEditorPopover'
import { translate } from '@/i18n/i18n'

export function CanvasPill({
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
      <rect
        x={x - width / 2}
        y={y - 8}
        width={width}
        height={16}
        rx={8}
        fill="var(--card)"
        stroke="var(--border)"
      />
      <text
        x={x}
        y={y + 3.5}
        textAnchor="middle"
        fontSize="9.5"
        fontStyle={italic ? 'italic' : undefined}
        fill={textColor}
      >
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
  kind: 'work' | 'check' | 'fix' | 'single-agent' | 'task-graph' | 'review'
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
      <rect
        x={x}
        y={CENTER_Y - NODE_H / 2}
        width={NODE_W}
        height={NODE_H}
        rx={4}
        fill="var(--card)"
        stroke="var(--border)"
      />
      <rect
        x={x}
        y={CENTER_Y - NODE_H / 2 + 6}
        width={3}
        height={NODE_H - 12}
        rx={1.5}
        fill={accentColor}
      />
      <text
        x={x + 12}
        y={CENTER_Y - 5}
        fontSize="8.5"
        fontWeight="600"
        fill="var(--muted-foreground)"
      >
        {truncateLabel(topLabel, 20)}
      </text>
      <text x={x + 12} y={CENTER_Y + 11} fontSize="11.5" fontWeight="600" fill="var(--foreground)">
        {truncateLabel(bottomLabel, 18)}
      </text>
    </g>
  )
}

export function PipelineCanvasStageNode({
  item,
  isSelected,
  stageIssues,
  onSelectStage
}: {
  item: PipelineStageLayout
  isSelected: boolean
  stageIssues: readonly PipelineValidationIssue[]
  onSelectStage: (stageId: string, tab: StagePopoverTab) => void
}): React.JSX.Element {
  const { stage, index, stageX, panelW, prevOutX, prevExitLabel, entryX, exitX, diamondX } = item
  const kindNode = stageKindNodeLabels(stage)
  const gateTab: StagePopoverTab =
    stage.kind === 'task-graph' ? 'tasks' : stage.kind === 'review' ? 'exit' : 'gate'
  const isInvalid = stageIssues.length > 0
  const panelStroke = isInvalid
    ? 'var(--destructive)'
    : isSelected
      ? 'var(--primary)'
      : 'var(--border)'
  const panelFill = isInvalid
    ? 'color-mix(in srgb, var(--destructive) 6%, var(--card))'
    : isSelected
      ? 'color-mix(in srgb, var(--primary) 6%, var(--card))'
      : 'color-mix(in srgb, var(--card) 92%, transparent)'
  const errorBadgeLabel = `${stageIssues.length} ${stageIssues.length === 1 ? 'error' : 'errors'}`
  const retryLabel = retryEdgeLabel(stage)
  const stageCenterX = (entryX + exitX) / 2
  const skipText =
    stage.skipConditions.length > 0
      ? `skip if ${stage.skipConditions.map(skipConditionLabel).join(' or ')}`
      : null

  return (
    <g>
      <path
        d={`M${prevOutX},${CENTER_Y} L${entryX},${CENTER_Y}`}
        fill="none"
        stroke="var(--muted-foreground)"
        strokeWidth="1.25"
        markerEnd="url(#pipeline-canvas-arrow)"
      />
      {prevExitLabel ? (
        <CanvasPill x={(prevOutX + entryX) / 2} y={CENTER_Y - 14} label={prevExitLabel} />
      ) : null}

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
        onKeyDown={(event) =>
          handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'instructions'))
        }
      >
        <rect
          x={stageX}
          y={CENTER_Y - PANEL_HALF_H}
          width={panelW}
          height={PANEL_HALF_H * 2}
          rx={8}
          fill={panelFill}
          stroke={panelStroke}
          strokeWidth={isSelected || isInvalid ? 1.5 : 1}
        />
        <text
          x={stageX + 12}
          y={CENTER_Y - PANEL_HALF_H + 18}
          fontSize="11.5"
          fontWeight="600"
          fill="var(--foreground)"
        >
          {`${index + 1} · ${truncateLabel(stage.name || stage.id, 18)}`}
        </text>
        <text
          x={stageX + panelW - 12}
          y={CENTER_Y - PANEL_HALF_H + 18}
          textAnchor="end"
          fontSize="10"
          fill="var(--muted-foreground)"
        >
          {stage.required
            ? translate(
                'auto.components.settings.pipelines.PipelineCanvasStageNode.62a267d1fa',
                'required'
              )
            : translate(
                'auto.components.settings.pipelines.PipelineCanvasStageNode.112c9b0ece',
                'optional'
              )}
        </text>
        {isInvalid ? (
          <g>
            <rect
              x={stageX + 12}
              y={CENTER_Y + PANEL_HALF_H - 24}
              width={pillWidth(errorBadgeLabel)}
              height={16}
              rx={8}
              fill="currentColor"
              fillOpacity={0.14}
              className="text-destructive"
              stroke="var(--color-destructive)"
            />
            <text
              x={stageX + 12 + pillWidth(errorBadgeLabel) / 2}
              y={CENTER_Y + PANEL_HALF_H - 12.5}
              textAnchor="middle"
              fontSize="9.5"
              fontWeight="600"
              fill="var(--destructive)"
            >
              {errorBadgeLabel}
            </text>
          </g>
        ) : null}
      </g>

      {stage.rounds?.mode === 'check-then-fix' ? (
        <g>
          <path
            d={`M${stageX + 16 + NODE_W},${CENTER_Y} L${stageX + panelW - 16 - NODE_W},${CENTER_Y}`}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth="1.2"
            markerEnd="url(#pipeline-canvas-arrow)"
          />
          <path
            d={`M${stageX + panelW - 16 - NODE_W / 2},${CENTER_Y - NODE_H / 2} C${stageX + panelW - 16 - NODE_W / 2},${CENTER_Y - 54} ${stageX + 16 + NODE_W / 2},${CENTER_Y - 54} ${stageX + 16 + NODE_W / 2},${CENTER_Y - NODE_H / 2 - 2}`}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth="1.2"
            markerEnd="url(#pipeline-canvas-arrow)"
          />
          <g
            data-canvas-interactive="true"
            role="button"
            tabIndex={0}
            aria-label={translate(
              'auto.components.settings.pipelines.PipelineCanvasStageNode.2461a8d6b1',
              '{{value0}} rounds ×{{value1}}',
              { value0: stage.name, value1: stage.rounds.max }
            )}
            className="cursor-pointer outline-none"
            onClick={(event) => {
              event.stopPropagation()
              onSelectStage(stage.id, 'rounds')
            }}
            onKeyDown={(event) =>
              handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'rounds'))
            }
          >
            <CanvasPill
              x={stageX + panelW / 2}
              y={CENTER_Y - 46}
              label={`×${stage.rounds.max}${stage.rounds.stopOnNoProgress ? ' · stop on no progress' : ''}`}
            />
          </g>
          <CanvasNodeBox
            x={stageX + 16}
            kind="check"
            accentColor="var(--agent-working)"
            topLabel={castShortLabel(stage.rounds.check?.cast ?? null)}
            bottomLabel={
              stage.rounds.check?.skill ? `Check · ${stage.rounds.check.skill}` : 'Check'
            }
            ariaLabel={translate(
              'auto.components.settings.pipelines.PipelineCanvasStageNode.b61074f565',
              '{{value0}} check node',
              { value0: stage.name }
            )}
            onSelect={() => onSelectStage(stage.id, 'rounds')}
          />
          <CanvasNodeBox
            x={stageX + panelW - 16 - NODE_W}
            kind="fix"
            accentColor="var(--agent-question)"
            topLabel={castShortLabel(stage.rounds.fix?.cast ?? null)}
            bottomLabel={stage.rounds.fix?.continueSession ? 'Fix · continues' : 'Fix'}
            ariaLabel={translate(
              'auto.components.settings.pipelines.PipelineCanvasStageNode.dbe1187ffa',
              '{{value0}} fix node',
              { value0: stage.name }
            )}
            onSelect={() => onSelectStage(stage.id, 'rounds')}
          />
        </g>
      ) : stage.rounds?.mode === 'single-agent' ? (
        <g>
          <path
            d={`M${entryX + NODE_W - 22},${CENTER_Y - NODE_H / 2} C${entryX + NODE_W - 22},${CENTER_Y - 52} ${entryX + 22},${CENTER_Y - 52} ${entryX + 22},${CENTER_Y - NODE_H / 2 - 2}`}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth="1.2"
            markerEnd="url(#pipeline-canvas-arrow)"
          />
          <g
            data-canvas-interactive="true"
            role="button"
            tabIndex={0}
            aria-label={translate(
              'auto.components.settings.pipelines.PipelineCanvasStageNode.2461a8d6b1',
              '{{value0}} rounds ×{{value1}}',
              { value0: stage.name, value1: stage.rounds.max }
            )}
            className="cursor-pointer outline-none"
            onClick={(event) => {
              event.stopPropagation()
              onSelectStage(stage.id, 'rounds')
            }}
            onKeyDown={(event) =>
              handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'rounds'))
            }
          >
            <CanvasPill x={entryX + NODE_W / 2} y={CENTER_Y - 44} label={`×${stage.rounds.max}`} />
          </g>
          <CanvasNodeBox
            x={entryX}
            kind="single-agent"
            accentColor="var(--primary)"
            topLabel={castShortLabel(stage.rounds.agent?.cast ?? null)}
            bottomLabel={stage.rounds.agent?.skill || stage.name}
            ariaLabel={translate(
              'auto.components.settings.pipelines.PipelineCanvasStageNode.ab1b9954fa',
              '{{value0}} single-agent rounds node',
              { value0: stage.name }
            )}
            onSelect={() => onSelectStage(stage.id, 'rounds')}
          />
        </g>
      ) : kindNode ? (
        <CanvasNodeBox
          x={entryX}
          kind={kindNode.kind}
          accentColor={kindNode.accentColor}
          topLabel={kindNode.top}
          bottomLabel={kindNode.bottom}
          ariaLabel={`${stage.name} ${kindNode.full}`}
          onSelect={() => onSelectStage(stage.id, kindNode.tab)}
        />
      ) : (
        <CanvasNodeBox
          x={entryX}
          kind="work"
          accentColor="var(--primary)"
          topLabel={stage.interactive ? 'INTERACTIVE' : castShortLabel(stage.cast)}
          bottomLabel={stage.skill || stage.name}
          ariaLabel={translate(
            'auto.components.settings.pipelines.PipelineCanvasStageNode.72319c3e70',
            '{{value0}} work node',
            { value0: stage.name }
          )}
          onSelect={() => onSelectStage(stage.id, 'instructions')}
        />
      )}

      <path
        d={`M${exitX},${CENTER_Y} L${diamondX - DIAMOND_HALF_W},${CENTER_Y}`}
        fill="none"
        stroke="var(--muted-foreground)"
        strokeWidth="1.25"
        markerEnd="url(#pipeline-canvas-arrow)"
      />
      <g
        data-canvas-interactive="true"
        data-gate-stage-id={stage.id}
        role="button"
        tabIndex={0}
        aria-label={translate(
          'auto.components.settings.pipelines.PipelineCanvasStageNode.5f5f1d649c',
          '{{value0}} gate: {{value1}}',
          { value0: stage.name, value1: gateShortLabel(stage.gate) }
        )}
        className="cursor-pointer outline-none"
        onClick={(event) => {
          event.stopPropagation()
          onSelectStage(stage.id, gateTab)
        }}
        onKeyDown={(event) =>
          handleInteractiveKeyDown(event, () => onSelectStage(stage.id, gateTab))
        }
      >
        <polygon
          points={`${diamondX - DIAMOND_HALF_W},${CENTER_Y} ${diamondX},${CENTER_Y - DIAMOND_HALF_H} ${diamondX + DIAMOND_HALF_W},${CENTER_Y} ${diamondX},${CENTER_Y + DIAMOND_HALF_H}`}
          fill="var(--card)"
          stroke={gateStrokeColor(stage.gate.kind)}
          strokeWidth="1.4"
        />
        <text
          x={diamondX}
          y={CENTER_Y + 3.5}
          textAnchor="middle"
          fontSize="9.5"
          fontWeight="500"
          fill="var(--foreground)"
        >
          {gateShortLabel(stage.gate)}
        </text>
      </g>

      <path
        d={`M${diamondX},${CENTER_Y + DIAMOND_HALF_H} L${diamondX},${CENTER_Y + 54} L${stageCenterX},${CENTER_Y + 54} L${stageCenterX},${CENTER_Y + NODE_H / 2 + 2}`}
        fill="none"
        stroke="var(--muted-foreground)"
        strokeWidth="1.2"
        markerEnd="url(#pipeline-canvas-arrow)"
      />
      <CanvasPill
        x={(diamondX + stageCenterX) / 2}
        y={CENTER_Y + 54}
        label={retryLabel}
        textColor="var(--agent-question-text)"
      />

      {skipText ? (
        <g
          data-canvas-interactive="true"
          data-skip-stage-id={stage.id}
          role="button"
          tabIndex={0}
          aria-label={translate(
            'auto.components.settings.pipelines.PipelineCanvasStageNode.f600c6f992',
            '{{value0}} skip condition: {{value1}}',
            { value0: stage.name, value1: skipText }
          )}
          className="cursor-pointer outline-none"
          onClick={(event) => {
            event.stopPropagation()
            onSelectStage(stage.id, 'skip')
          }}
          onKeyDown={(event) =>
            handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'skip'))
          }
        >
          <path
            d={`M${stageX - 18},${CENTER_Y} C${stageX - 18},${CENTER_Y - 122} ${diamondX + DIAMOND_HALF_W + 18},${CENTER_Y - 122} ${diamondX + DIAMOND_HALF_W + 18},${CENTER_Y - 2}`}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth="1.2"
            strokeDasharray="4 4"
            markerEnd="url(#pipeline-canvas-arrow)"
          />
          <CanvasPill
            x={(stageX + diamondX + DIAMOND_HALF_W) / 2}
            y={CENTER_Y - 100}
            label={skipText}
            italic
          />
        </g>
      ) : null}
    </g>
  )
}
