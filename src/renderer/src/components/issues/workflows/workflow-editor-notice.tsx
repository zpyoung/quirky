import React from 'react'
import { TriangleAlert } from 'lucide-react'

/** A warning-family strip for something the author should know but that does not block editing. */
export function WorkflowWarningNotice({
  slot,
  children,
  actions
}: {
  slot: string
  children: React.ReactNode
  actions?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="status"
      data-slot={slot}
      className="flex flex-wrap items-center gap-2.5 rounded-lg border border-status-warning-border bg-status-warning-background px-3.5 py-2.5 text-xs text-status-warning-foreground"
    >
      <TriangleAlert className="size-4 shrink-0" />
      <p className="min-w-0 flex-1">{children}</p>
      {actions ? <div className="flex items-center gap-1.5">{actions}</div> : null}
    </div>
  )
}
