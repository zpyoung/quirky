import React from 'react'
import { ShieldCheck } from 'lucide-react'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'

type WorkflowApprovalScopeProps = {
  /** Each distinct plan the ticked issues would be approved for. */
  summaries: readonly string[]
  /** True when more than one issue can be ticked, so the sentence says "each". */
  perIssue: boolean
}

/** Spells out exactly which plans starting the runs approves, on the host-owned security surface. */
export function WorkflowApprovalScope({
  summaries,
  perIssue
}: WorkflowApprovalScopeProps): React.JSX.Element | null {
  if (summaries.length === 0) {
    return null
  }
  return (
    <SecuritySurface>
      <div
        data-slot="workflow-approval-scope"
        className="flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5 text-xs"
      >
        <ShieldCheck className="mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 space-y-1">
          <p>
            {perIssue
              ? translate('issues.workflows.scope.each', 'For each selected issue you approve:')
              : translate('issues.workflows.scope.one', 'You approve:')}
          </p>
          <ul className="list-disc pl-4 font-medium">
            {summaries.map((summary) => (
              <li key={summary}>{summary}</li>
            ))}
          </ul>
          <p className="text-muted-foreground">
            {translate(
              'issues.workflows.scope.later',
              'Later start-work steps follow their own approval setting.'
            )}
          </p>
        </div>
      </div>
    </SecuritySurface>
  )
}
