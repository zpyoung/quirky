import React, { useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { WorkflowRunSummary } from '../../../../../shared/issues/workflows/workflow-run-types'
import {
  AutomationActivePane,
  AutomationHeldPane,
  AutomationPendingPane,
  AutomationQueuedPane,
  AutomationRecentPane
} from './AutomationRunPanes'
import { AutomationHeader } from './AutomationHeader'
import { AutomationWorkflowsPane } from './AutomationWorkflowsPane'
import { useWorkflowRunActions } from './workflow-run-actions'

type AutomationTab = 'workflows' | 'pending' | 'held' | 'queued' | 'active' | 'recent'

const ACTIVE_STATES: ReadonlySet<WorkflowRunSummary['state']> = new Set([
  'advancing',
  'launching',
  'active',
  'waiting'
])

function byCreatedAt(left: WorkflowRunSummary, right: WorkflowRunSummary): number {
  return left.createdAt - right.createdAt
}

function byQueuePosition(left: WorkflowRunSummary, right: WorkflowRunSummary): number {
  return (
    (left.queuePosition ?? Number.MAX_SAFE_INTEGER) -
    (right.queuePosition ?? Number.MAX_SAFE_INTEGER)
  )
}

/** Active runs with the ones that need attention first, then the longest running. */
function byAttentionThenAge(left: WorkflowRunSummary, right: WorkflowRunSummary): number {
  const attention = Number(right.needsAttention !== null) - Number(left.needsAttention !== null)
  return attention !== 0 ? attention : byCreatedAt(left, right)
}

type AutomationViewProps = {
  targetKey: string
  title: string
  onOpenEditor: (workflow: string | null, initialYaml?: string) => void
  onOpenRun: (runId: string) => void
  onOpenArchived: (workflow: string) => void
  onOpenReview: (workflow: string) => void
}

/** Every workflow and every match of one project: pause and cap, workflows, and the run tabs. */
export function AutomationView({
  targetKey,
  title,
  onOpenEditor,
  onOpenRun,
  onOpenArchived,
  onOpenReview
}: AutomationViewProps): React.JSX.Element {
  const state = useAppStore((store) => store.issueWorkflowsTargets[targetKey])
  const issues = useAppStore((store) => store.issuesTargets[targetKey]?.issues)
  const actions = useWorkflowRunActions(targetKey)
  const [tab, setTab] = useState<AutomationTab>('workflows')

  const runs = state?.runs
  const groups = useMemo(() => {
    const all = runs ?? []
    return {
      pending: all.filter((run) => run.state === 'pending').toSorted(byCreatedAt),
      held: all.filter((run) => run.state === 'held').toSorted(byCreatedAt),
      queued: all.filter((run) => run.state === 'queued').toSorted(byQueuePosition),
      active: all.filter((run) => ACTIVE_STATES.has(run.state)).toSorted(byAttentionThenAge)
    }
  }, [runs])
  const titleOf = (issueId: string): string =>
    issues?.find((issue) => issue.id === issueId)?.title ?? ''

  if (!state || !state.loaded) {
    return (
      <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {translate('issues.workflows.automation.loading', 'Loading automation…')}
      </div>
    )
  }
  if (state.error && !state.supported) {
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        {state.error}
      </p>
    )
  }

  const counts: Record<Exclude<AutomationTab, 'recent'>, number> = {
    workflows: state.workflows.length,
    pending: groups.pending.length,
    held: groups.held.length,
    queued: groups.queued.length,
    active: groups.active.length
  }
  const tabs: { id: AutomationTab; label: string }[] = [
    { id: 'workflows', label: translate('issues.workflows.automation.tabWorkflows', 'Workflows') },
    { id: 'pending', label: translate('issues.workflows.automation.tabPending', 'Pending') },
    { id: 'held', label: translate('issues.workflows.automation.tabHeld', 'Held') },
    { id: 'queued', label: translate('issues.workflows.automation.tabQueued', 'Queued') },
    { id: 'active', label: translate('issues.workflows.automation.tabActive', 'Active') },
    { id: 'recent', label: translate('issues.workflows.automation.tabRecent', 'Recent') }
  ]

  return (
    <div data-slot="automation-view" className="flex min-h-0 flex-1 flex-col">
      <AutomationHeader targetKey={targetKey} title={title} settings={state.settings} />
      {state.error ? (
        <p role="alert" className="border-b border-border px-4 py-1.5 text-xs text-destructive">
          {state.error}
        </p>
      ) : null}
      {actions.error ? (
        <p role="alert" className="border-b border-border px-4 py-1.5 text-xs text-destructive">
          {actions.error}
        </p>
      ) : null}
      <Tabs
        value={tab}
        onValueChange={(next) => {
          const found = tabs.find((candidate) => candidate.id === next)
          if (found) {
            setTab(found.id)
          }
        }}
        className="min-h-0 flex-1"
      >
        <div className="border-b border-border px-3">
          <TabsList
            variant="line"
            aria-label={translate('issues.workflows.automation.tabs', 'Automation sections')}
          >
            {tabs.map(({ id, label }) => (
              <TabsTrigger key={id} value={id}>
                <span className="text-xs">{label}</span>
                {id !== 'recent' && counts[id] > 0 ? (
                  <span className="text-2xs text-muted-foreground">{counts[id]}</span>
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="workflows">
          <AutomationWorkflowsPane
            targetKey={targetKey}
            workflows={state.workflows}
            archived={state.archived}
            onOpenEditor={onOpenEditor}
            onOpenArchived={onOpenArchived}
            onOpenReview={onOpenReview}
          />
        </TabsContent>
        <TabsContent value="pending">
          <AutomationPendingPane runs={groups.pending} actions={actions} onOpenRun={onOpenRun} />
        </TabsContent>
        <TabsContent value="held">
          <AutomationHeldPane runs={groups.held} actions={actions} onOpenRun={onOpenRun} />
        </TabsContent>
        <TabsContent value="queued">
          <AutomationQueuedPane
            runs={groups.queued}
            workflows={state.workflows}
            actions={actions}
            onOpenRun={onOpenRun}
          />
        </TabsContent>
        <TabsContent value="active">
          <AutomationActivePane runs={groups.active} actions={actions} onOpenRun={onOpenRun} />
        </TabsContent>
        <TabsContent value="recent">
          <AutomationRecentPane events={state.recent} titleOf={titleOf} onOpenRun={onOpenRun} />
        </TabsContent>
      </Tabs>
    </div>
  )
}
