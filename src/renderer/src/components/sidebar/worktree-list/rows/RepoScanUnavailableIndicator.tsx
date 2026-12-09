import React from 'react'
import { TriangleAlert } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../../shared/repo-types'
import type { WorktreeScanFailureKind } from '../../../../../../shared/worktree-scan-failure'
import { isLocalToolchainFailure, resolveRepoScanFailure } from '../../repo-scan-failure'
import {
  handleRepoHeaderActionPointerDown,
  stopRepoHeaderKeyboardToggle
} from './header-event-guards'

/**
 * Marks a repo whose worktree scan failed, so its rows are retained but cannot be trusted.
 * Click re-runs the scan: the failure is otherwise re-tried only by the next incidental refresh.
 */
export function RepoScanUnavailableIndicator({ repo }: { repo: Repo }): React.JSX.Element | null {
  const detected = useAppStore((s) => s.detectedWorktreesByRepo[repo.id])
  const fetchWorktrees = useAppStore((s) => s.fetchWorktrees)
  const [pending, setPending] = React.useState(false)
  const failure = resolveRepoScanFailure(repo, detected)
  // Why: machine-wide failures are explained once by the sidebar banner, not on every repo.
  if (!failure || isLocalToolchainFailure(failure)) {
    return null
  }
  const title = translate(
    'auto.components.sidebar.RepoScanUnavailableIndicator.title',
    'Worktree scan failed for {{value0}}',
    { value0: repo.displayName }
  )
  const retryLabel = translate(
    'auto.components.sidebar.RepoScanUnavailableIndicator.retry',
    'Retry scan'
  )
  const { executionHostId, isLocalMac, kind: failureKind, reason } = failure
  const failureMessageByKind: Partial<Record<WorktreeScanFailureKind, string>> = {
    'xcode-license': translate(
      'auto.components.sidebar.RepoScanUnavailableIndicator.xcodeLicense',
      'Apple developer tools require license acceptance before Git can run.'
    ),
    'developer-tools': translate(
      'auto.components.sidebar.RepoScanUnavailableIndicator.developerTools',
      'Apple command-line developer tools are missing or unavailable.'
    ),
    'architecture-mismatch': translate(
      'auto.components.sidebar.RepoScanUnavailableIndicator.architectureMismatch',
      'A Git-related executable could not run because its CPU architecture is incompatible with this execution host. Install Git and related tools for the host architecture.'
    )
  }
  const failureMessage = failureMessageByKind[failureKind] ?? reason
  const diagnosticText = [
    `Repository: ${repo.displayName}`,
    ...(isLocalMac
      ? [`Path: ${repo.path}`, 'Client platform: macOS']
      : [`Execution host: ${executionHostId}`]),
    `Failure: ${reason}`
  ].join('\n')
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          data-repo-header-action=""
          className={cn(
            'inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] text-destructive',
            pending && 'opacity-60'
          )}
          aria-label={title}
          onKeyDown={stopRepoHeaderKeyboardToggle}
          onPointerDown={handleRepoHeaderActionPointerDown}
          onClick={(event) => event.stopPropagation()}
        >
          <TriangleAlert className="size-3.5" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" sideOffset={6} className="w-72 text-xs">
        <div className="space-y-1">
          <div className="font-medium">{title}</div>
          <pre className="scrollbar-sleek max-h-36 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs text-muted-foreground">
            {failureMessage}
          </pre>
          <div className="text-muted-foreground">
            {translate(
              'auto.components.sidebar.RepoScanUnavailableIndicator.retained',
              'Existing worktrees are kept until a scan succeeds.'
            )}
          </div>
          <div className="flex items-center justify-start gap-3 border-t border-border/60 pt-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={pending}
              aria-busy={pending}
              onClick={() => {
                setPending(true)
                void fetchWorktrees(repo.id, { executionHostId }).finally(() => setPending(false))
              }}
            >
              {retryLabel}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => void window.api.ui.writeClipboardText(diagnosticText)}
            >
              {translate(
                'auto.components.sidebar.RepoScanUnavailableIndicator.copyDiagnostics',
                'Copy diagnostics'
              )}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
