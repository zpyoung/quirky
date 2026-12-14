import React from 'react'
import { AlertCircle } from 'lucide-react'

/** Destructive alert listing what blocks saving; `note` explains the consequence below it. */
export function FlowProblemsBanner({
  slot = 'flow-problems-banner',
  summary,
  note
}: {
  slot?: string
  summary: React.ReactNode
  note?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="alert"
      data-slot={slot}
      className="flex items-start gap-2.5 rounded-lg border border-destructive/50 bg-destructive/10 px-3.5 py-2.5 text-xs text-foreground"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="space-y-1">
        <p className="font-medium">{summary}</p>
        {note ? <p className="text-muted-foreground">{note}</p> : null}
      </div>
    </div>
  )
}
