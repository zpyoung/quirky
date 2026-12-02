import React from 'react'
import { Activity } from 'lucide-react'
import { cn } from '@/lib/utils'
import { AgentStateDot } from '@/components/AgentStateDot'
import { AgentWorkingSpinner } from '@/components/AgentWorkingSpinner'
import {
  StateIndicatorTooltip,
  type StateIndicatorTooltipSide
} from '@/components/StateIndicatorTooltip'
import { getWorktreeStatusLabel, type WorktreeStatus } from '@/lib/worktree-status'
import { StatusRingGlyph } from './StatusRingGlyph'
import { STATUS_GLYPHS, type StatusGlyphKind } from './status-indicator-glyphs'

// Why: re-export WorktreeStatus under the existing `Status` alias so the
// sidebar component and the canonical lib share one source of truth — the
// previous local union could silently drift if one side added a new state
// (e.g., 'error') and the other didn't.
export type Status = WorktreeStatus

type StatusIndicatorProps = Omit<React.ComponentProps<'span'>, 'title'> & {
  status: Status
  showTooltip?: boolean
  tooltipSide?: StateIndicatorTooltipSide
}

const AGENT_STATUS_TOOLTIP_STATUSES = new Set<Status>([
  'working',
  'monitoring',
  'permission',
  'failed',
  'interrupted',
  'unconfirmed',
  'done'
])

const StatusIndicator = React.memo(function StatusIndicator({
  status,
  className,
  showTooltip = true,
  tooltipSide,
  ...rest
}: StatusIndicatorProps) {
  const label = getWorktreeStatusLabel(status)
  const tooltipLabel = showTooltip && AGENT_STATUS_TOOLTIP_STATUSES.has(status) ? label : null
  const glyph = STATUS_GLYPHS[status]

  const indicator = (
    <span
      role="img"
      aria-label={label}
      className={cn('inline-flex h-3 w-3 shrink-0 items-center justify-center', className)}
      {...rest}
    >
      {renderStatusGlyph(glyph)}
    </span>
  )

  return (
    <StateIndicatorTooltip label={tooltipLabel} side={tooltipSide}>
      {indicator}
    </StateIndicatorTooltip>
  )
})

function renderStatusGlyph(glyph: StatusGlyphKind): React.JSX.Element {
  switch (glyph) {
    case 'spinning-ring':
      return <AgentWorkingSpinner className="size-2" />
    case 'pulsing-activity':
      return (
        <Activity
          className="size-3 text-agent-working animate-pulse motion-reduce:animate-none"
          aria-hidden="true"
        />
      )
    case 'filled-dot':
      return <span className="block size-2 rounded-full bg-agent-question" />
    case 'broken-ring':
      return <StatusRingGlyph pattern="broken" className="text-agent-failed" />
    case 'gapped-ring':
      return <StatusRingGlyph pattern="gapped" className="text-muted-foreground" />
    case 'checked-ring':
      return <StatusRingGlyph pattern="solid" withCheck className="text-agent-done" />
    case 'solid-dot':
      return <span className="block size-2 rounded-full bg-agent-done" />
    case 'unconfirmed-dot':
      return <AgentStateDot state="unconfirmed" size="md" title={null} />
    case 'hollow-ring':
      return <StatusRingGlyph pattern="solid" className="text-muted-foreground/60" />
  }
}

export default StatusIndicator
