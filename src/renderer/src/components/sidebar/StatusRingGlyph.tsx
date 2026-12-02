import React from 'react'
import { cn } from '@/lib/utils'

const RING_RADIUS = 4.5
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

export type StatusRingPattern = 'solid' | 'broken' | 'gapped' | 'dashed'

const RING_DASH_ARRAYS: Record<StatusRingPattern, string | undefined> = {
  solid: undefined,
  broken: `6 ${(RING_CIRCUMFERENCE - 18) / 3}`,
  gapped: `${RING_CIRCUMFERENCE - 5} 5`,
  dashed: `2 ${(RING_CIRCUMFERENCE - 16) / 8}`
}

type StatusRingGlyphProps = {
  pattern: StatusRingPattern
  withCheck?: boolean
  className?: string
  'data-sleeping-ring'?: ''
}

export function StatusRingGlyph({
  pattern,
  withCheck = false,
  className,
  ...dataAttributes
}: StatusRingGlyphProps): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      aria-hidden="true"
      className={cn('size-3 shrink-0', className)}
      {...dataAttributes}
    >
      <circle
        cx="6"
        cy="6"
        r={RING_RADIUS}
        strokeDasharray={RING_DASH_ARRAYS[pattern]}
        strokeLinecap={pattern === 'solid' ? 'butt' : 'round'}
        transform="rotate(-90 6 6)"
      />
      {withCheck ? (
        <path d="M4 6.2 5.4 7.5 8 4.8" strokeLinecap="round" strokeLinejoin="round" />
      ) : null}
    </svg>
  )
}
