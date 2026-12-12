import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { GitHistoryItem } from '../../../../../../shared/git-history'
import type { GitHistoryPanelState } from '../sync/git-history-panel'
import { translate } from '@/i18n/i18n'

export type ChangeScope = 'all' | 'uncommitted' | 'history' | GitHistoryItem

export function ChangeScopeMenu({
  scope,
  onSelect,
  onOpenChange,
  history,
  allowHistory,
  onRetry,
  onLoadMore
}: {
  scope: ChangeScope
  onSelect: (scope: ChangeScope) => void
  onOpenChange: (open: boolean) => void
  history: GitHistoryPanelState
  allowHistory: boolean
  onRetry: () => void
  onLoadMore: () => void
}) {
  const label =
    typeof scope === 'object'
      ? scope.subject
      : scope === 'history'
        ? 'Commits'
        : scope === 'uncommitted'
          ? 'Uncommitted'
          : 'All changes'
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="min-w-0 justify-start"
          aria-label={translate(
            'auto.components.right.sidebar.source.control.panel.change.scope.menu.bc3869f0ea',
            'Change scope: {{value0}}',
            { value0: label }
          )}
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="scrollbar-sleek max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
      >
        <DropdownMenuItem onSelect={() => onSelect('all')}>
          {translate(
            'auto.components.right.sidebar.source.control.panel.change.scope.menu.4da10e74cb',
            'All changes'
          )}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onSelect('uncommitted')}>
          {translate(
            'auto.components.right.sidebar.source.control.panel.change.scope.menu.a94dfbea49',
            'Uncommitted'
          )}
        </DropdownMenuItem>
        {allowHistory && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              {translate(
                'auto.components.right.sidebar.source.control.panel.change.scope.menu.bd88336cdf',
                'Commits'
              )}
            </DropdownMenuLabel>
            {history.result?.items.map((commit) => (
              <DropdownMenuItem key={commit.id} onSelect={() => onSelect(commit)}>
                <span className="min-w-0 flex-1 truncate" title={commit.subject}>
                  {commit.subject}
                </span>
                <span className="shrink-0 font-mono text-2xs text-muted-foreground">
                  {commit.id.slice(0, 7)}
                </span>
              </DropdownMenuItem>
            ))}
            {history.status === 'error' && (
              <DropdownMenuLabel className="text-muted-foreground" role="status">
                {history.error}
              </DropdownMenuLabel>
            )}
            {history.result?.hasMore && history.status !== 'error' && (
              <DropdownMenuItem
                disabled={history.status === 'refreshing'}
                onSelect={(event) => {
                  event.preventDefault()
                  onLoadMore()
                }}
              >
                {history.status === 'refreshing'
                  ? translate(
                      'sourceControl.gitHistory.loadingMoreCommits',
                      'Loading more commits…'
                    )
                  : translate('sourceControl.gitHistory.loadMoreCommits', 'Load more commits')}
              </DropdownMenuItem>
            )}
            {history.status === 'error' ? (
              <DropdownMenuItem
                onSelect={(event) => {
                  event.preventDefault()
                  onRetry()
                }}
              >
                {translate(
                  'auto.components.right.sidebar.source.control.panel.change.scope.menu.4b87786de2',
                  'Retry loading commits'
                )}
              </DropdownMenuItem>
            ) : history.status === 'idle' || history.status === 'loading' ? (
              <DropdownMenuLabel className="text-muted-foreground" role="status">
                {translate(
                  'auto.components.right.sidebar.source.control.panel.change.scope.menu.b4e90067dc',
                  'Loading commits…'
                )}
              </DropdownMenuLabel>
            ) : null}
            <DropdownMenuItem onSelect={() => onSelect('history')}>
              {translate(
                'auto.components.right.sidebar.source.control.panel.change.scope.menu.351db9a027',
                'Browse commits'
              )}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
