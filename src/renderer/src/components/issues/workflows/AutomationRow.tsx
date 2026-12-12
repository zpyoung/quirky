import React from 'react'
import { cn } from '@/lib/utils'

type AutomationRowProps = {
  slot: string
  issueId: string
  title: string
  /** The sentence under the title: which workflow, why, and since when. */
  detail: React.ReactNode
  badges?: React.ReactNode
  actions?: React.ReactNode
  /** Opens the thing the row is about; the title is plain text without it. */
  onOpen?: () => void
  highlighted?: boolean
}

/** One dense row of an Automation tab: issue id and title, a detail line, badges and buttons. */
export function AutomationRow({
  slot,
  issueId,
  title,
  detail,
  badges,
  actions,
  onOpen,
  highlighted = false
}: AutomationRowProps): React.JSX.Element {
  const heading = (
    <>
      <span className="mr-2 font-mono text-xs text-muted-foreground">{issueId}</span>
      <span className="text-foreground">{title}</span>
    </>
  )
  return (
    <li
      data-slot={slot}
      data-issue-id={issueId}
      className={cn(
        'flex items-center gap-2 border-b border-border px-3 py-2 text-[13px]',
        highlighted && 'bg-status-warning-background/40'
      )}
    >
      <div className="min-w-0 flex-1">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="block max-w-full truncate rounded-sm text-left outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {heading}
          </button>
        ) : (
          <div className="truncate">{heading}</div>
        )}
        <div className="truncate text-xs text-muted-foreground">{detail}</div>
      </div>
      {badges}
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </li>
  )
}
