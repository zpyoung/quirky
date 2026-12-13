import React, { useState } from 'react'
import { Workflow } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { IssueRecord } from '../../../../../shared/issues/issue-types'
import {
  WORKFLOW_IN_FLIGHT_RUN_STATES,
  type WorkflowSummary
} from '../../../../../shared/issues/workflows/workflow-run-types'
import { WorkflowStartRunsDialog } from './WorkflowStartRunsDialog'

type IssueRunWorkflowButtonProps = {
  targetKey: string
  issue: IssueRecord
  readOnly: boolean
}

/**
 * Run workflow… beside Start work: pick any workflow with a live revision, whether or not the
 * issue matches its trigger, then confirm the plan it would approve. Hidden on a host without workflows.
 */
export function IssueRunWorkflowButton({
  targetKey,
  issue,
  readOnly
}: IssueRunWorkflowButtonProps): React.JSX.Element | null {
  const supported = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.supported)
  const workflows = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.workflows)
  const runs = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.runs)
  const [open, setOpen] = useState(false)
  const [chosen, setChosen] = useState<WorkflowSummary | null>(null)
  if (supported !== true) {
    return null
  }
  const runnable = (workflows ?? []).filter((workflow) => workflow.liveRev !== null)
  const busyWorkflowUids = new Set(
    (runs ?? [])
      .filter(
        (run) => run.issueId === issue.id && WORKFLOW_IN_FLIGHT_RUN_STATES.includes(run.state)
      )
      .map((run) => run.workflowUid)
  )

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={readOnly}
            data-slot="issue-run-workflow"
          >
            <Workflow />
            {translate('issues.workflows.runWorkflow.button', 'Run workflow…')}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72">
          <Command surface="inline" density="menu">
            <CommandInput
              placeholder={translate('issues.workflows.runWorkflow.search', 'Find a workflow…')}
            />
            <CommandList>
              <CommandEmpty>
                {translate('issues.workflows.runWorkflow.none', 'No workflows to run.')}
              </CommandEmpty>
              <CommandGroup>
                {runnable.map((workflow) => {
                  const running = busyWorkflowUids.has(workflow.uid)
                  return (
                    <CommandItem
                      key={workflow.uid}
                      value={workflow.name}
                      disabled={running}
                      onSelect={() => {
                        setOpen(false)
                        setChosen(workflow)
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{workflow.name}</span>
                      {running ? (
                        <span className="text-2xs text-muted-foreground">
                          {translate(
                            'issues.workflows.runWorkflow.running',
                            'Already running for this issue'
                          )}
                        </span>
                      ) : workflow.enabled ? null : (
                        <span className="text-2xs text-muted-foreground">
                          {translate('issues.workflows.runWorkflow.off', 'Off')}
                        </span>
                      )}
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      <WorkflowStartRunsDialog
        targetKey={targetKey}
        workflow={chosen?.slug ?? null}
        workflowName={chosen?.name ?? ''}
        source={{ kind: 'issue', issueId: issue.id }}
        onClose={() => setChosen(null)}
      />
    </>
  )
}
