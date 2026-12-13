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
  retryEdgeLabel,
  skipConditionLabel,
  type PipelineStageLayout
} from './pipeline-canvas-layout'
import type { StagePopoverTab } from './StageEditorPopover'
import { translate } from '@/i18n/i18n'
import { FlowCanvasPill } from '../../flow-canvas/FlowCanvasPill'
import { FlowNodeBox } from '../../flow-canvas/FlowNodeBox'
import {
  FLOW_CANVAS_ARROW_MARKER_END,
  handleInteractiveKeyDown,
  pillWidth,
  truncateLabel
} from '../../flow-canvas/flow-canvas-geometry'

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
        markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
      />
      {prevExitLabel ? (
        <FlowCanvasPill x={(prevOutX + entryX) / 2} y={CENTER_Y - 14} label={prevExitLabel} />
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
            markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
          />
          <path
            d={`M${stageX + panelW - 16 - NODE_W / 2},${CENTER_Y - NODE_H / 2} C${stageX + panelW - 16 - NODE_W / 2},${CENTER_Y - 54} ${stageX + 16 + NODE_W / 2},${CENTER_Y - 54} ${stageX + 16 + NODE_W / 2},${CENTER_Y - NODE_H / 2 - 2}`}
            fill="none"
            stroke="var(--muted-foreground)"
            strokeWidth="1.2"
            markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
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
            <FlowCanvasPill
              x={stageX + panelW / 2}
              y={CENTER_Y - 46}
              label={`×${stage.rounds.max}${stage.rounds.stopOnNoProgress ? ' · stop on no progress' : ''}`}
            />
          </g>
          <FlowNodeBox
            x={stageX + 16}
            y={CENTER_Y - NODE_H / 2}
            width={NODE_W}
            height={NODE_H}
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
          <FlowNodeBox
            x={stageX + panelW - 16 - NODE_W}
            y={CENTER_Y - NODE_H / 2}
            width={NODE_W}
            height={NODE_H}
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
            markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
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
            <FlowCanvasPill
              x={entryX + NODE_W / 2}
              y={CENTER_Y - 44}
              label={`×${stage.rounds.max}`}
            />
          </g>
          <FlowNodeBox
            x={entryX}
            y={CENTER_Y - NODE_H / 2}
            width={NODE_W}
            height={NODE_H}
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
      ) : (
        <FlowNodeBox
          x={entryX}
          y={CENTER_Y - NODE_H / 2}
          width={NODE_W}
          height={NODE_H}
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
        markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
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
          onSelectStage(stage.id, 'gate')
        }}
        onKeyDown={(event) =>
          handleInteractiveKeyDown(event, () => onSelectStage(stage.id, 'gate'))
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
        markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
      />
      <FlowCanvasPill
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
            markerEnd={FLOW_CANVAS_ARROW_MARKER_END}
          />
          <FlowCanvasPill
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
