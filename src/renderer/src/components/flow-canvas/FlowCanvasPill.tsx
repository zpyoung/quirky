import React from 'react'
import { pillWidth } from './flow-canvas-geometry'

/** SVG label chip centered on (x, y), sized to its text. */
export function FlowCanvasPill({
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
