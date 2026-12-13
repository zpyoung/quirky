import { useMemo } from 'react'
import { ChevronsUpDown, Trash2 } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import type { IssueRecord, IssueSavedView } from '../../../../shared/issues/issue-types'
import type { IssuesMainView } from '@/store/slices/issues'
import { countIssuesForView, savedViewId } from './issue-view-filters'
import { IssuesSaveViewPopover } from './IssuesSaveViewPopover'
import { projectIssuesPageData } from './issues-targets'

type ViewRowProps = {
  label: string
  count?: number
  current: boolean
  onSelect: () => void
  onDelete?: () => void
}

function ViewRow({ label, count, current, onSelect, onDelete }: ViewRowProps): React.JSX.Element {
  return (
    <div
      data-current={current ? 'true' : undefined}
      className={cn(
        'group flex h-7 items-center rounded-md text-[13px] hover:bg-accent',
        current && 'bg-accent'
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-current={current ? 'page' : undefined}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {count ? <span className="text-xs text-muted-foreground">{count}</span> : null}
      </button>
      {onDelete ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="mr-1 hidden group-hover:inline-flex"
          aria-label={translate('issues.views.delete', 'Delete view')}
          onClick={onDelete}
        >
          <Trash2 />
        </Button>
      ) : null}
    </div>
  )
}

type IssuesViewsSidebarProps = {
  scopeTitle: string
  issues: readonly IssueRecord[]
  savedViews: readonly IssueSavedView[]
  viewId: string
  mainView: IssuesMainView
  triageCount: number
  readOnly: boolean
  onSelectView: (viewId: string) => void
  onOpenTriage: () => void
  onOpenDecisions: () => void
  /** Absent when the host has no workflows, which hides the Automation row. */
  automation?: { pendingCount: number; onOpen: () => void }
  onSaveView: (name: string) => Promise<void>
  onDeleteView: (viewId: string) => void
}

export function IssuesViewsSidebar({
  scopeTitle,
  issues,
  savedViews,
  viewId,
  mainView,
  triageCount,
  readOnly,
  onSelectView,
  onOpenTriage,
  onOpenDecisions,
  automation,
  onSaveView,
  onDeleteView
}: IssuesViewsSidebarProps): React.JSX.Element {
  const repos = useAppStore((state) => state.repos)
  const openIssuesPage = useAppStore((state) => state.openIssuesPage)
  const scopeOptions = useMemo(() => {
    const seen = new Set<string>()
    return repos.filter((repo) => {
      const key = getProjectIdentityKey(repo)
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
  }, [repos])
  const onIssuesView = mainView === 'issues'
  const builtIns = [
    { id: 'active', label: translate('issues.views.active', 'Active') },
    { id: 'backlog', label: translate('issues.views.backlog', 'Backlog') },
    { id: 'agents', label: translate('issues.views.agents', 'Agents working') },
    { id: 'all', label: translate('issues.views.all', 'All issues') }
  ]

  return (
    <aside
      data-slot="issues-views-sidebar"
      className="flex w-52 shrink-0 flex-col gap-1 overflow-y-auto scrollbar-sleek border-r border-border p-2"
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="mb-1 justify-between">
            <span className="truncate">{scopeTitle}</span>
            <ChevronsUpDown className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {scopeOptions.map((repo) => (
            <DropdownMenuItem
              key={repo.id}
              onSelect={() => openIssuesPage(projectIssuesPageData(repo))}
            >
              {repo.displayName}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <ViewRow
        label={translate('issues.views.triage', 'Triage')}
        count={triageCount}
        current={mainView === 'triage'}
        onSelect={onOpenTriage}
      />
      {builtIns.map((view) => (
        <ViewRow
          key={view.id}
          label={view.label}
          count={view.id === 'all' ? undefined : countIssuesForView(issues, view.id, savedViews)}
          current={onIssuesView && viewId === view.id}
          onSelect={() => onSelectView(view.id)}
        />
      ))}
      <ViewRow
        label={translate('issues.views.decisions', 'Decisions')}
        current={mainView === 'decisions'}
        onSelect={onOpenDecisions}
      />
      {automation ? (
        <ViewRow
          label={translate('issues.views.automation', 'Automation')}
          count={automation.pendingCount}
          current={mainView === 'automation'}
          onSelect={automation.onOpen}
        />
      ) : null}
      <h2 className="mt-3 px-2 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
        {translate('issues.views.saved', 'Saved views')}
      </h2>
      {savedViews.map((view) => (
        <ViewRow
          key={view.id}
          label={view.name}
          count={countIssuesForView(issues, savedViewId(view), savedViews)}
          current={onIssuesView && viewId === savedViewId(view)}
          onSelect={() => onSelectView(savedViewId(view))}
          onDelete={readOnly ? undefined : () => onDeleteView(view.id)}
        />
      ))}
      <IssuesSaveViewPopover disabled={readOnly} onSave={onSaveView} />
    </aside>
  )
}
