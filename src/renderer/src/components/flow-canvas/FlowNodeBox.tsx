import React from 'react'
import { handleInteractiveKeyDown, truncateLabel } from './flow-canvas-geometry'

export type FlowNodeStatus = 'done' | 'active' | 'failed' | 'untaken'

const STATUS_STROKE: Record<FlowNodeStatus, string> = {
  done: 'var(--agent-done)',
  active: 'var(--agent-working)',
  failed: 'var(--agent-failed)',
  untaken: 'var(--border)'
}

/**
 * Card node with an accent bar and two label lines. `status` outlines the node for a run view;
 * `dimmed` fades it. Without `onSelect` the node is inert.
 */
export function FlowNodeBox({
  x,
  y,
  width,
  height,
  kind,
  accentColor,
  topLabel,
  bottomLabel,
  ariaLabel,
  onSelect,
  status,
  dimmed = false
}: {
  x: number
  y: number
  width: number
  height: number
  kind: string
  accentColor: string
  topLabel: string
  bottomLabel: string
  ariaLabel: string
  onSelect?: () => void
  status?: FlowNodeStatus
  dimmed?: boolean
}): React.JSX.Element {
  const centerY = y + height / 2
  const interactive = onSelect !== undefined
  return (
    <g
      data-canvas-interactive={interactive ? 'true' : undefined}
      data-node-kind={kind}
      data-status={status}
      data-dimmed={dimmed ? 'true' : undefined}
      role={interactive ? 'button' : 'img'}
      tabIndex={interactive ? 0 : undefined}
      aria-label={ariaLabel}
      className={interactive ? 'cursor-pointer outline-none' : 'outline-none'}
      opacity={dimmed ? 0.45 : undefined}
      onClick={
        onSelect
          ? (event) => {
              event.stopPropagation()
              onSelect()
            }
          : undefined
      }
      onKeyDown={onSelect ? (event) => handleInteractiveKeyDown(event, onSelect) : undefined}
    >
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        rx={4}
        fill="var(--card)"
        stroke={status ? STATUS_STROKE[status] : 'var(--border)'}
        strokeWidth={status && status !== 'untaken' ? 1.5 : undefined}
        strokeDasharray={status === 'untaken' ? '4 3' : undefined}
      />
      <rect x={x} y={y + 6} width={3} height={height - 12} rx={1.5} fill={accentColor} />
      <text
        x={x + 12}
        y={centerY - 5}
        fontSize="8.5"
        fontWeight="600"
        fill="var(--muted-foreground)"
      >
        {truncateLabel(topLabel, 20)}
      </text>
      <text x={x + 12} y={centerY + 11} fontSize="11.5" fontWeight="600" fill="var(--foreground)">
        {truncateLabel(bottomLabel, 18)}
      </text>
    </g>
  )
}
