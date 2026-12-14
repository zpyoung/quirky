import { useCallback, useEffect, useMemo, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import {
  issuesTargetKey,
  issuesTriageCount,
  issuesWorkflowPendingCount
} from '@/store/slices/issues'
import type { IssueFieldPatch } from '@/store/slices/issues'
import type {
  IssueRecord,
  IssueSavedView,
  IssueSavedViewFilter
} from '../../../../shared/issues/issue-types'
import type { IssueTarget } from '@/runtime/runtime-issues-client'
import { DecisionsView } from './DecisionsView'
import { IssueBoard } from './IssueBoard'
import { IssueList } from './IssueList'
import { IssueSidePane } from './IssueSidePane'
import { IssueTriageInbox } from './IssueTriageInbox'
import { effectiveViewFilter, filterIssuesForView } from './issue-view-filters'
import {
  IssuesEmptyState,
  IssuesErrorState,
  IssuesLoadingRows,
  IssuesReadOnlyBanner
} from './IssuesPageStates'
import { IssuesPaneResizeHandle } from './IssuesPaneResizeHandle'
import { IssuesToolbar } from './IssuesToolbar'
import { IssuesViewsSidebar } from './IssuesViewsSidebar'
import { AutomationArea } from './workflows/AutomationArea'
import { useIssuesPaneResize } from './use-issues-pane-resize'

const NO_ISSUES: readonly IssueRecord[] = []
const NO_SAVED_VIEWS: readonly IssueSavedView[] = []
const NO_FILTERS: IssueSavedViewFilter = {}

function viewTitle(viewId: string, savedViewName: string | undefined): string {
  switch (viewId) {
    case 'triage':
      return translate('issues.views.triage', 'Triage')
    case 'active':
      return translate('issues.views.active', 'Active')
    case 'backlog':
      return translate('issues.views.backlog', 'Backlog')
    case 'agents':
      return translate('issues.views.agents', 'Agents working')
    case 'all':
      return translate('issues.views.all', 'All issues')
  }
  return savedViewName ?? translate('issues.views.all', 'All issues')
}

type IssuesWorkspaceProps = { target: IssueTarget; environmentId?: string; title: string }

/** The Issues page for one target: views sidebar, list or board, and the open issue's side pane. */
export function IssuesWorkspace({
  target,
  environmentId,
  title
}: IssuesWorkspaceProps): React.JSX.Element {
  const retainIssuesTarget = useAppStore((state) => state.retainIssuesTarget)
  const retainIssueWorkflowsTarget = useAppStore((state) => state.retainIssueWorkflowsTarget)
  const refreshIssuesTarget = useAppStore((state) => state.refreshIssuesTarget)
  const selectIssue = useAppStore((state) => state.selectIssue)
  const setIssuesViewPreferences = useAppStore((state) => state.setIssuesViewPreferences)
  const updateIssueFields = useAppStore((state) => state.updateIssueFields)
  const saveIssuesView = useAppStore((state) => state.saveIssuesView)
  const deleteIssuesView = useAppStore((state) => state.deleteIssuesView)
  const requestIssueQuickCreate = useAppStore((state) => state.requestIssueQuickCreate)
  const getKnownWorktreeById = useAppStore((state) => state.getKnownWorktreeById)
  const { workspace, project, group } = target
  const key = issuesTargetKey(environmentId, target)
  const state = useAppStore((store) => store.issuesTargets[key])
  const { containerRef, paneWidth, isResizing, onResizeStart } = useIssuesPaneResize()
  const [expanded, setExpanded] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    const retained = retainIssuesTarget({ workspace, project, group }, environmentId, 'full')
    return retained.release
  }, [retainIssuesTarget, workspace, project, group, environmentId])

  useEffect(() => {
    const retained = retainIssueWorkflowsTarget({ workspace, project, group }, environmentId)
    return retained.release
  }, [retainIssueWorkflowsTarget, workspace, project, group, environmentId])
  const automationSupported = useAppStore(
    (store) => store.issueWorkflowsTargets[key]?.supported === true
  )

  const issues = state?.issues ?? NO_ISSUES
  const savedViews = state?.savedViews ?? NO_SAVED_VIEWS
  const filters = state?.filters ?? NO_FILTERS
  const requestedMainView = state?.mainView ?? 'issues'
  const mainView =
    requestedMainView === 'automation' && !automationSupported ? 'issues' : requestedMainView
  const effectiveViewId =
    mainView === 'triage'
      ? 'triage'
      : mainView === 'decisions' || mainView === 'automation'
        ? 'all'
        : (state?.viewId ?? 'active')
  const viewMode = state?.viewMode ?? 'list'
  const readOnly = state?.readOnly ?? false
  const savedViewName = savedViews.find((view) => `saved:${view.id}` === effectiveViewId)?.name

  const listIssues = useMemo(
    () => filterIssuesForView(issues, effectiveViewId, savedViews, filters),
    [issues, effectiveViewId, savedViews, filters]
  )
  const worktreeOptions = useMemo(() => {
    const names = new Map<string, string>()
    for (const issue of issues) {
      if (issue.filedBy.kind !== 'human' && issue.filedBy.worktreeId) {
        names.set(
          issue.filedBy.worktreeId,
          names.get(issue.filedBy.worktreeId) ?? issue.filedBy.worktreeId
        )
      }
      for (const work of issue.linkedWork) {
        if (work.kind === 'worktree') {
          names.set(work.worktreeId, work.name)
        }
      }
    }
    return [...names].map(([id, fallback]) => ({
      id,
      name: getKnownWorktreeById(id)?.displayName ?? fallback
    }))
  }, [issues, getKnownWorktreeById])

  const selectedId = state?.selectedIssueId ?? null
  const selectedIssue =
    (selectedId ? issues.find((issue) => issue.id === selectedId) : undefined) ??
    (state?.detail && state.detail.issue.id === selectedId ? state.detail.issue : null)

  const handleSelect = useCallback(
    (issue: IssueRecord) => selectIssue(key, issue.id),
    [selectIssue, key]
  )
  const handleSelectId = useCallback((id: string) => selectIssue(key, id), [selectIssue, key])
  const handleMove = useCallback(
    (issue: IssueRecord, patch: IssueFieldPatch) => {
      void updateIssueFields(key, issue, patch).then((outcome) =>
        setActionError(outcome.kind === 'error' ? outcome.message : null)
      )
    },
    [updateIssueFields, key]
  )
  const openIssueFromInbox = useCallback(
    (issueId: string) => {
      setIssuesViewPreferences(key, { mainView: 'issues', viewId: 'all', filters: {} })
      selectIssue(key, issueId)
    },
    [setIssuesViewPreferences, selectIssue, key]
  )
  const handleFiltersChange = useCallback(
    (next: IssueSavedViewFilter) => setIssuesViewPreferences(key, { filters: next }),
    [setIssuesViewPreferences, key]
  )

  if (!state) {
    return <IssuesLoadingRows />
  }
  const empty = state.loaded && issues.length === 0
  const failed = state.error !== null && !state.loaded

  const renderMain = (): React.JSX.Element => {
    if (failed) {
      return (
        <IssuesErrorState
          remote={environmentId !== undefined}
          detail={state.error ?? ''}
          onRetry={() => void refreshIssuesTarget(key)}
        />
      )
    }
    if (!state.loaded) {
      return <IssuesLoadingRows />
    }
    if (mainView === 'triage') {
      return (
        <IssueTriageInbox
          targetKey={key}
          target={target}
          environmentId={environmentId}
          revision={state.revision}
          readOnly={readOnly}
          onOpenIssue={openIssueFromInbox}
        />
      )
    }
    if (mainView === 'decisions') {
      return (
        <DecisionsView
          target={target}
          environmentId={environmentId}
          revision={state.revision}
          readOnly={readOnly}
          onOpenIssue={openIssueFromInbox}
        />
      )
    }
    if (mainView === 'automation') {
      return <AutomationArea targetKey={key} title={title} />
    }
    if (empty) {
      return (
        <IssuesEmptyState disabled={readOnly} onNewIssue={() => requestIssueQuickCreate(key)} />
      )
    }
    if (viewMode === 'board') {
      return (
        <IssueBoard
          issues={listIssues}
          selectedId={selectedId}
          readOnly={readOnly}
          onSelect={handleSelect}
          onOpenTriage={() =>
            setIssuesViewPreferences(key, { mainView: 'triage', viewId: 'triage' })
          }
          onMove={handleMove}
        />
      )
    }
    return listIssues.length === 0 ? (
      <p className="p-6 text-sm text-muted-foreground">
        {translate('issues.list.nothingHere', 'No issues in this view.')}
      </p>
    ) : (
      <IssueList issues={listIssues} selectedId={selectedId} onSelect={handleSelect} />
    )
  }

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      onKeyDown={(event) => {
        const target = event.target
        const typing =
          target instanceof HTMLElement &&
          (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
        if (event.key === 'Escape' && selectedId && !typing) {
          selectIssue(key, null)
          setExpanded(false)
        }
      }}
    >
      {readOnly ? <IssuesReadOnlyBanner /> : null}
      <div className="flex min-h-0 flex-1">
        <IssuesViewsSidebar
          scopeTitle={title}
          issues={issues}
          savedViews={savedViews}
          viewId={state.viewId}
          mainView={mainView}
          triageCount={issuesTriageCount(state)}
          readOnly={readOnly}
          onSelectView={(viewId) =>
            setIssuesViewPreferences(key, { viewId, mainView: 'issues', filters: {} })
          }
          onOpenTriage={() =>
            setIssuesViewPreferences(key, { mainView: 'triage', viewId: 'triage' })
          }
          onOpenDecisions={() => setIssuesViewPreferences(key, { mainView: 'decisions' })}
          automation={
            automationSupported
              ? {
                  pendingCount: issuesWorkflowPendingCount(state),
                  onOpen: () => setIssuesViewPreferences(key, { mainView: 'automation' })
                }
              : undefined
          }
          onSaveView={(name) =>
            saveIssuesView(key, name, effectiveViewFilter(effectiveViewId, savedViews, filters))
          }
          onDeleteView={(viewId) => void deleteIssuesView(key, viewId)}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <IssuesToolbar
            title={
              mainView === 'decisions'
                ? translate('issues.views.decisions', 'Decisions')
                : mainView === 'automation'
                  ? translate('issues.views.automation', 'Automation')
                  : viewTitle(effectiveViewId, savedViewName)
            }
            filters={filters}
            labels={state.labels}
            worktreeOptions={worktreeOptions}
            viewMode={viewMode}
            showViewControls={!empty && !failed && mainView === 'issues'}
            readOnly={readOnly}
            onFiltersChange={handleFiltersChange}
            onViewModeChange={(mode) => setIssuesViewPreferences(key, { viewMode: mode })}
            onNewIssue={() => requestIssueQuickCreate(key)}
          />
          {actionError ? (
            <p role="alert" className="border-b border-border px-3 py-1 text-xs text-destructive">
              {actionError}
            </p>
          ) : null}
          <div ref={containerRef} className="relative flex min-h-0 flex-1">
            {expanded && selectedIssue ? null : (
              <div className="relative flex min-w-0 flex-1 flex-col overflow-y-auto scrollbar-sleek">
                {renderMain()}
                {selectedIssue ? (
                  <IssuesPaneResizeHandle isResizing={isResizing} onResizeStart={onResizeStart} />
                ) : null}
              </div>
            )}
            {selectedIssue ? (
              <div
                style={expanded ? undefined : { width: paneWidth }}
                className={cn(
                  'flex min-h-0 border-l border-border',
                  expanded ? 'flex-1' : 'shrink-0'
                )}
              >
                <IssueSidePane
                  targetKey={key}
                  issue={selectedIssue}
                  detail={state.detail}
                  conflict={state.conflict}
                  labelCatalog={state.labels}
                  readOnly={readOnly}
                  expanded={expanded}
                  onToggleExpanded={() => setExpanded((current) => !current)}
                  onClose={() => {
                    selectIssue(key, null)
                    setExpanded(false)
                  }}
                  onSelectIssueId={handleSelectId}
                />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  )
}
