import React, { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { useAppStore } from '@/store'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useHostSupportsViewSections } from '@/store/slices/ui/ui-update-host-compat'
import { cn } from '@/lib/utils'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID,
  type SavedWorkspaceView
} from '../../../../../shared/workspace-view/workspace-view-ui'
import { attentionToneClassName } from '../workspace-attention/attention-tone'
import { useNeedsYouSummary } from '../workspace-attention/use-needs-you'
import { ProjectGroupNameDialog } from '../ProjectGroupNameDialog'
import { useWindowWorkspaceView } from './workspace-view-state'
import {
  deleteSavedView,
  removeViewSection,
  renameSavedView,
  setNeedsYouTabHidden,
  setSavedViewStarred,
  showSavedViewAsSection,
  switchWorkspaceView
} from './workspace-view-actions'

/**
 * The sidebar view of every workspace that wants a look: waiting, unread or failing checks. Named
 * apart from the titlebar's Needs you, which counts only items waiting on the user.
 */
export function attentionViewName(): string {
  return translate('auto.components.sidebar.WorkspaceViewTabs.needsYou', 'Attention')
}

function ViewTab({
  active,
  dirty,
  onSelect,
  children,
  viewId
}: {
  active: boolean
  dirty?: boolean
  onSelect: () => void
  children: React.ReactNode
  viewId: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-view-tab={viewId}
      onClick={onSelect}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1 rounded-[5px] px-2 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        active
          ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
          : 'text-muted-foreground hover:bg-worktree-sidebar-accent/60 hover:text-foreground'
      )}
    >
      {children}
      {dirty ? (
        <span
          aria-label={translate(
            'auto.components.sidebar.WorkspaceViewTabs.unsavedChanges',
            'Unsaved changes'
          )}
          className="size-1.5 rounded-full bg-primary"
        />
      ) : null}
    </button>
  )
}

function ViewsOverflowMenu({
  hiddenViews,
  needsYouHidden,
  activeSaved
}: {
  hiddenViews: readonly SavedWorkspaceView[]
  needsYouHidden: boolean
  activeSaved: SavedWorkspaceView | null
}): React.JSX.Element {
  const [renaming, setRenaming] = useState(false)
  const hostSupportsViewSections = useHostSupportsViewSections()
  const shownAsSection = useAppStore((s) =>
    s.workspaceViewSections.some((section) => section.viewId === activeSaved?.id)
  )
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            className="size-6 shrink-0"
            aria-label={translate(
              'auto.components.sidebar.WorkspaceViewTabs.moreViews',
              'More views'
            )}
            data-view-overflow=""
          >
            <ChevronDown className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>
            {translate('auto.components.sidebar.WorkspaceViewTabs.views', 'Views')}
          </DropdownMenuLabel>
          {hiddenViews.map((view) => (
            <DropdownMenuItem key={view.id} onSelect={() => switchWorkspaceView(view.id)}>
              <span className="truncate">{view.name}</span>
            </DropdownMenuItem>
          ))}
          {needsYouHidden ? (
            <DropdownMenuItem onSelect={() => switchWorkspaceView(BUILTIN_NEEDS_YOU_VIEW_ID)}>
              {attentionViewName()}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          {needsYouHidden ? (
            <DropdownMenuItem onSelect={() => setNeedsYouTabHidden(false)}>
              {translate(
                'auto.components.sidebar.WorkspaceViewTabs.showNeedsYou',
                'Show Attention tab'
              )}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => setNeedsYouTabHidden(true)}>
              {translate(
                'auto.components.sidebar.WorkspaceViewTabs.hideNeedsYou',
                'Hide Attention tab'
              )}
            </DropdownMenuItem>
          )}
          {activeSaved ? (
            <>
              <DropdownMenuItem onSelect={() => setRenaming(true)}>
                {translate('auto.components.sidebar.WorkspaceViewTabs.rename', 'Rename view…')}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => setSavedViewStarred(activeSaved.id, !activeSaved.starred)}
              >
                {activeSaved.starred
                  ? translate(
                      'auto.components.sidebar.WorkspaceViewTabs.unstar',
                      'Remove from tabs'
                    )
                  : translate('auto.components.sidebar.WorkspaceViewTabs.star', 'Show as a tab')}
              </DropdownMenuItem>
              {hostSupportsViewSections ? (
                <DropdownMenuItem
                  onSelect={() =>
                    shownAsSection
                      ? removeViewSection(activeSaved.id)
                      : showSavedViewAsSection(activeSaved.id)
                  }
                >
                  {shownAsSection
                    ? translate(
                        'auto.components.sidebar.WorkspaceViewTabs.removeSection',
                        'Remove section from All'
                      )
                    : translate(
                        'auto.components.sidebar.WorkspaceViewTabs.showAsSection',
                        'Show as a section on All'
                      )}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => deleteSavedView(activeSaved.id)}
              >
                {translate('auto.components.sidebar.WorkspaceViewTabs.delete', 'Delete view')}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {activeSaved ? (
        <ProjectGroupNameDialog
          open={renaming}
          title={translate('auto.components.sidebar.WorkspaceViewTabs.renameTitle', 'Rename view')}
          description={translate(
            'auto.components.sidebar.WorkspaceViewTabs.renameDescription',
            'Rename this saved view.'
          )}
          initialName={activeSaved.name}
          confirmLabel={translate(
            'auto.components.sidebar.WorkspaceViewTabs.renameConfirm',
            'Rename'
          )}
          onOpenChange={setRenaming}
          onSubmit={(name) => renameSavedView(activeSaved.id, name)}
        />
      ) : null}
    </>
  )
}

/** The view tab strip: All, Attention with its count, starred views, and a chevron for the rest. */
export function WorkspaceViewTabs(): React.JSX.Element {
  const savedViews = useAppStore((s) => s.savedWorkspaceViews)
  const needsYouHidden = useAppStore((s) =>
    s.hiddenBuiltinViews.includes(BUILTIN_NEEDS_YOU_VIEW_ID)
  )
  const view = useWindowWorkspaceView()
  const { count, erroredCount } = useNeedsYouSummary()
  const starred = savedViews.filter((saved) => saved.starred)
  const unstarred = savedViews.filter((saved) => !saved.starred)
  const activeSaved = savedViews.find((saved) => saved.id === view.viewId) ?? null
  return (
    <div
      role="tablist"
      data-workspace-view-strip=""
      className="flex min-w-0 shrink-0 items-center gap-0.5 px-2 pb-1"
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-sleek">
        <ViewTab
          viewId={ALL_WORKSPACE_VIEW_ID}
          active={view.viewId === ALL_WORKSPACE_VIEW_ID}
          dirty={view.viewId === ALL_WORKSPACE_VIEW_ID && view.isChanged}
          onSelect={() => switchWorkspaceView(ALL_WORKSPACE_VIEW_ID)}
        >
          {translate('auto.components.sidebar.WorkspaceViewTabs.all', 'All')}
        </ViewTab>
        {needsYouHidden ? null : (
          <ViewTab
            viewId={BUILTIN_NEEDS_YOU_VIEW_ID}
            active={view.viewId === BUILTIN_NEEDS_YOU_VIEW_ID}
            onSelect={() => switchWorkspaceView(BUILTIN_NEEDS_YOU_VIEW_ID)}
          >
            {attentionViewName()}
            {count > 0 ? (
              <span
                data-tone={erroredCount > 0 ? 'red' : 'amber'}
                className={cn(
                  'rounded-full border px-1 text-[10px] leading-4 tabular-nums',
                  attentionToneClassName(erroredCount > 0 ? 'red' : 'amber')
                )}
              >
                {count}
              </span>
            ) : null}
          </ViewTab>
        )}
        {(activeSaved && !activeSaved.starred ? [...starred, activeSaved] : starred).map(
          (saved) => (
            <ViewTab
              key={saved.id}
              viewId={saved.id}
              active={view.viewId === saved.id}
              dirty={view.viewId === saved.id && view.isChanged}
              onSelect={() => switchWorkspaceView(saved.id)}
            >
              <span className="max-w-24 truncate">{saved.name}</span>
            </ViewTab>
          )
        )}
      </div>
      <ViewsOverflowMenu
        hiddenViews={unstarred}
        needsYouHidden={needsYouHidden}
        activeSaved={activeSaved}
      />
    </div>
  )
}
