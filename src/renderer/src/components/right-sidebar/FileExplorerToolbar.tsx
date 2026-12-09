import React from 'react'
import { Ellipsis, ListCollapse, Loader2, RefreshCw, Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { WorktreeOpenInMenuItems } from '@/components/sidebar/WorktreeOpenInMenu'
import { translate } from '@/i18n/i18n'
import { useOptionalShortcutLabel } from '@/hooks/useShortcutLabel'
import { cn } from '@/lib/utils'

type FileExplorerToolbarProps = {
  repoName: string
  worktreePath: string
  connectionId?: string | null
  runtimeEnvironmentId?: string | null
  ownerUnresolved?: boolean
  workspaceId?: string | null
  refresh: {
    isRefreshing: boolean
    showRefreshSpinner: boolean
    handleRefresh: () => void
  }
  canRefresh: boolean
  canCollapseAll: boolean
  onCollapseAll: () => void
  showGitIgnoredFilesToggle: boolean
  showGitIgnoredFiles: boolean
  onToggleGitIgnoredFiles: () => void
  showDotfiles: boolean
  onToggleDotfiles: () => void
  searchOpen: boolean
  hasActiveSearchFilters: boolean
  searchRegionId?: string
  searchToggleRef?: React.Ref<HTMLButtonElement>
  onToggleSearch: () => void
}

export function FileExplorerToolbar({
  repoName,
  worktreePath,
  connectionId,
  runtimeEnvironmentId,
  ownerUnresolved,
  workspaceId,
  refresh,
  canRefresh,
  canCollapseAll,
  onCollapseAll,
  showGitIgnoredFilesToggle,
  showGitIgnoredFiles,
  onToggleGitIgnoredFiles,
  showDotfiles,
  onToggleDotfiles,
  searchOpen,
  hasActiveSearchFilters,
  searchRegionId,
  searchToggleRef,
  onToggleSearch
}: FileExplorerToolbarProps): React.JSX.Element {
  const toggleDotfilesShortcut = useOptionalShortcutLabel('fileExplorer.toggleDotfiles')
  const panelSearchShortcut = useOptionalShortcutLabel('fileExplorer.search')
  const globalSearchShortcut = useOptionalShortcutLabel('sidebar.search.toggle')
  const searchShortcuts = [panelSearchShortcut, globalSearchShortcut].filter(
    (label, index, all): label is string => Boolean(label) && all.indexOf(label) === index
  )
  const searchLabel = translate(
    'auto.components.right.sidebar.SearchQueryRow.queryLabel',
    'Search files'
  )
  return (
    <div data-explorer-toolbar="" className="flex h-7 min-h-7 items-center gap-1.5 px-2">
      <span
        className="min-w-0 flex-1 truncate text-xs font-medium text-foreground"
        title={repoName}
      >
        {repoName}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            ref={searchToggleRef}
            type="button"
            variant="muted-field-icon"
            size="icon-xs"
            data-explorer-search-toggle=""
            className="relative"
            aria-label={searchLabel}
            aria-expanded={searchOpen}
            aria-controls={searchRegionId}
            onClick={onToggleSearch}
          >
            <Search className="size-3" />
            {!searchOpen && hasActiveSearchFilters ? (
              <span className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-foreground" />
            ) : null}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {searchShortcuts.length > 0
            ? `${searchLabel} (${searchShortcuts.join(' / ')})`
            : searchLabel}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className={cn(
              'text-muted-foreground hover:text-foreground',
              !canCollapseAll && 'cursor-not-allowed opacity-50'
            )}
            aria-label={translate(
              'auto.components.right.sidebar.FileExplorerToolbar.6026b16950',
              'Collapse All'
            )}
            aria-disabled={!canCollapseAll}
            // Why: native disabled buttons suppress Radix tooltip triggers in Chromium.
            onClick={(event) => {
              if (!canCollapseAll) {
                event.preventDefault()
                return
              }
              onCollapseAll()
            }}
          >
            <ListCollapse className="size-3" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {translate(
            'auto.components.right.sidebar.FileExplorerToolbar.6026b16950',
            'Collapse All'
          )}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className={cn(
              'text-muted-foreground hover:text-foreground',
              !canRefresh && 'cursor-not-allowed opacity-50'
            )}
            aria-label={translate(
              'auto.components.right.sidebar.FileExplorerToolbar.d95e30fe28',
              'Refresh Explorer'
            )}
            aria-disabled={!canRefresh || refresh.isRefreshing}
            disabled={refresh.isRefreshing}
            onClick={(event) => {
              if (!canRefresh) {
                event.preventDefault()
                return
              }
              refresh.handleRefresh()
            }}
          >
            {refresh.showRefreshSpinner ? (
              <Loader2 className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {translate(
            'auto.components.right.sidebar.FileExplorerToolbar.d95e30fe28',
            'Refresh Explorer'
          )}
        </TooltipContent>
      </Tooltip>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="text-muted-foreground hover:text-foreground"
                aria-label={translate(
                  'auto.components.right.sidebar.FileExplorerToolbar.31b4c3195d',
                  'More Explorer Actions'
                )}
              >
                <Ellipsis className="size-3" />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {translate(
              'auto.components.right.sidebar.FileExplorerToolbar.31b4c3195d',
              'More Explorer Actions'
            )}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" className="min-w-[12rem]">
          <DropdownMenuCheckboxItem checked={showDotfiles} onCheckedChange={onToggleDotfiles}>
            {translate(
              'auto.components.right.sidebar.FileExplorerToolbar.78f133232c',
              'Show Dotfiles'
            )}
            {toggleDotfilesShortcut ? (
              <DropdownMenuShortcut>{toggleDotfilesShortcut}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuCheckboxItem>
          {showGitIgnoredFilesToggle ? (
            <DropdownMenuCheckboxItem
              checked={showGitIgnoredFiles}
              onCheckedChange={onToggleGitIgnoredFiles}
            >
              {translate(
                'auto.components.right.sidebar.FileExplorerToolbar.d238264654',
                'Show Git Ignored Files'
              )}
            </DropdownMenuCheckboxItem>
          ) : null}
          <DropdownMenuSeparator />
          <WorktreeOpenInMenuItems
            worktreePath={worktreePath}
            connectionId={connectionId}
            runtimeEnvironmentId={runtimeEnvironmentId}
            ownerUnresolved={ownerUnresolved}
            workspace={workspaceId ? { workspaceId } : null}
            labelPrefix="Open in "
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
