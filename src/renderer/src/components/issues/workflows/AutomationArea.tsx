import React, { useState } from 'react'
import { useAppStore } from '@/store'
import type { IssueWorkflowsRoute } from '@/store/slices/issue-workflows'
import { AutomationView } from './AutomationView'
import { WorkflowArchivedView } from './WorkflowArchivedView'
import { WorkflowEditor } from './WorkflowEditor'
import { WorkflowReviewView } from './WorkflowReviewView'
import { WorkflowRunView } from './WorkflowRunView'
import { WorkflowStartRunsDialog } from './WorkflowStartRunsDialog'

const LIST_ROUTE: IssueWorkflowsRoute = { kind: 'list' }

type AutomationAreaProps = { targetKey: string; title: string }

/** The main area of the Automation view: the list, or the editor, run view or review it opened. */
export function AutomationArea({ targetKey, title }: AutomationAreaProps): React.JSX.Element {
  const route = useAppStore((state) => state.issueWorkflowsRoutes[targetKey]) ?? LIST_ROUTE
  const setRoute = useAppStore((state) => state.setIssueWorkflowsRoute)
  const workflows = useAppStore((state) => state.issueWorkflowsTargets[targetKey]?.workflows)
  const [runOnThese, setRunOnThese] = useState<string | null>(null)
  const go = (next: IssueWorkflowsRoute): void => setRoute(targetKey, next)
  const toList = (): void => go(LIST_ROUTE)
  const runOnTheseName = workflows?.find((workflow) => workflow.slug === runOnThese)?.name ?? ''

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {route.kind === 'list' ? (
        <AutomationView
          targetKey={targetKey}
          title={title}
          onOpenEditor={(workflow, initialYaml) =>
            go({ kind: 'editor', workflow, ...(initialYaml ? { initialYaml } : {}) })
          }
          onOpenRun={(runId) => go({ kind: 'run', runId })}
          onOpenArchived={(workflow) => go({ kind: 'archived', workflow })}
          onOpenReview={(workflow) => go({ kind: 'review', workflow })}
        />
      ) : null}
      {route.kind === 'editor' ? (
        <WorkflowEditor
          targetKey={targetKey}
          workflow={route.workflow}
          initialYaml={route.initialYaml}
          onClose={toList}
          onOpenReview={(workflow) => go({ kind: 'review', workflow })}
          onRunOnThese={setRunOnThese}
        />
      ) : null}
      {route.kind === 'run' ? (
        <WorkflowRunView
          targetKey={targetKey}
          runId={route.runId}
          onClose={toList}
          onOpenWorkflow={(workflow) => go({ kind: 'editor', workflow })}
        />
      ) : null}
      {route.kind === 'archived' ? (
        <WorkflowArchivedView
          targetKey={targetKey}
          workflow={route.workflow}
          onClose={toList}
          onOpenRun={(runId) => go({ kind: 'run', runId })}
        />
      ) : null}
      {route.kind === 'review' ? (
        <WorkflowReviewView targetKey={targetKey} workflow={route.workflow} onClose={toList} />
      ) : null}
      <WorkflowStartRunsDialog
        targetKey={targetKey}
        workflow={runOnThese}
        workflowName={runOnTheseName}
        source={{ kind: 'matches' }}
        onClose={() => setRunOnThese(null)}
      />
    </div>
  )
}
