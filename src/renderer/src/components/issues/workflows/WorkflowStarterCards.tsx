import React from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { translate } from '@/i18n/i18n'
import {
  WORKFLOW_STARTERS,
  type WorkflowStarter
} from '../../../../../shared/issues/workflows/workflow-starters'

type WorkflowStarterCardsProps = {
  /** Opens the editor on an unsaved draft; null starts from scratch. */
  onPick: (starter: WorkflowStarter | null) => void
}

/** The empty state of the Workflows tab: three starters and a blank workflow. */
export function WorkflowStarterCards({ onPick }: WorkflowStarterCardsProps): React.JSX.Element {
  return (
    <div data-slot="workflow-starters" className="flex flex-col gap-4 p-6">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">
          {translate('issues.workflows.starters.title', 'No workflows yet')}
        </h2>
        <p className="max-w-2xl text-xs text-muted-foreground">
          {translate(
            'issues.workflows.starters.body',
            'A workflow runs when an issue starts matching its trigger. It can start work, wait, comment, file follow-ups and notify you. Start from one of these, or from scratch.'
          )}
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {WORKFLOW_STARTERS.map((starter) => (
          <button
            key={starter.id}
            type="button"
            data-starter={starter.id}
            onClick={() => onPick(starter)}
            className="rounded-xl text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <Card className="h-full gap-1 py-4 transition-colors hover:bg-accent">
              <CardHeader className="gap-1">
                <CardTitle className="text-sm">{starter.name}</CardTitle>
                <CardDescription className="text-xs">{starter.description}</CardDescription>
              </CardHeader>
            </Card>
          </button>
        ))}
      </div>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => onPick(null)}>
          {translate('issues.workflows.starters.scratch', 'Start from scratch')}
        </Button>
      </div>
    </div>
  )
}
