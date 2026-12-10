import type { JSX } from 'react'
import { AlertTriangle, ChevronRight } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import { STATUS_COLORS, STATUS_LABELS } from '../right-sidebar/status-display'
import {
  hasWorktreeAtRiskLocalFiles,
  type WorktreeAtRiskLocalFiles
} from '../../../../shared/worktree-at-risk-local-files'
import { formatWorkspaceCleanupIgnoredFilesLabel } from '../workspace-cleanup/workspace-cleanup-candidate-labels'
import type {
  DeleteWorktreeChangeCheckState,
  DeleteWorktreeDirtyChangePreview
} from './delete-worktree-dirty-change-counts'

type ChangeHintProps = {
  changeCount: number | undefined
  checkState?: DeleteWorktreeChangeCheckState
  preview?: DeleteWorktreeDirtyChangePreview
}

export function DeleteWorktreeDirtyChangeHint({
  atRiskLocalFiles,
  ...changes
}: ChangeHintProps & { atRiskLocalFiles?: WorktreeAtRiskLocalFiles }): JSX.Element | null {
  if (!atRiskLocalFiles || !hasWorktreeAtRiskLocalFiles(atRiskLocalFiles)) {
    return <GitChangeHint {...changes} />
  }
  return (
    <>
      <GitChangeHint {...changes} />
      <div className="mt-0.5 flex items-start gap-1.5 text-destructive">
        <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        <span className="min-w-0 wrap-anywhere">
          {formatWorkspaceCleanupIgnoredFilesLabel(atRiskLocalFiles)}
        </span>
      </div>
    </>
  )
}

function GitChangeHint({ changeCount, checkState, preview }: ChangeHintProps): JSX.Element | null {
  if (changeCount === undefined) {
    if (!checkState) {
      return null
    }
    const statusLabel =
      checkState === 'complete'
        ? translate(
            'components.workspace.delete.changes.clean',
            'No uncommitted or untracked changes'
          )
        : checkState === 'unavailable'
          ? translate(
              'components.workspace.delete.changes.unavailable',
              'Changes could not be checked'
            )
          : translate('components.workspace.delete.changes.checking', 'Checking for changes…')
    return (
      <div className="mt-0.5 flex h-4 min-w-0 items-center text-muted-foreground">
        <span className="truncate">{statusLabel}</span>
      </div>
    )
  }

  const label =
    changeCount > 0
      ? `${changeCount} uncommitted or untracked ${changeCount === 1 ? 'change' : 'changes'}`
      : 'Uncommitted or untracked changes'

  const warningLabel = (
    <>
      <AlertTriangle className="size-3 shrink-0" />
      <span className="min-w-0 truncate font-medium">{label}</span>
    </>
  )

  if (!preview?.files.length) {
    const detailsLabel =
      checkState === 'checking'
        ? translate('components.workspace.delete.changes.checkingDetails', 'Checking…')
        : checkState === 'unavailable'
          ? translate(
              'components.workspace.delete.changes.unavailableDetails',
              'Details unavailable'
            )
          : null
    return (
      <div className="mt-0.5 flex h-4 min-w-0 items-center">
        <div className="flex w-fit max-w-full items-center gap-1.5 text-destructive">
          {warningLabel}
          {detailsLabel && <span className="shrink-0 text-muted-foreground">· {detailsLabel}</span>}
        </div>
      </div>
    )
  }

  return (
    <Collapsible className="mt-0.5 min-w-0">
      <CollapsibleTrigger
        type="button"
        aria-label={`${label}: ${translate('auto.components.sidebar.DeleteWorktreeDirtyChangeHint.showLoadedPaths', 'Show loaded paths')}`}
        className="group flex min-h-4 w-fit max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-left text-destructive hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {warningLabel}
        <ChevronRight
          className="size-3 shrink-0 group-data-[state=open]:rotate-90"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="min-w-0 space-y-1 pt-2">
        <p className="font-medium">
          {translate(
            'auto.components.sidebar.DeleteWorktreeDirtyChangeHint.loadedChangedPaths',
            'Loaded changed paths'
          )}
        </p>
        <p className="text-muted-foreground">
          {translate(
            'auto.components.sidebar.DeleteWorktreeDirtyChangeHint.loadedPathsNotice',
            'Loaded paths may be incomplete or out of date.'
          )}
        </p>
        <div
          role="region"
          aria-label={translate(
            'auto.components.sidebar.DeleteWorktreeDirtyChangeHint.loadedChangedPaths',
            'Loaded changed paths'
          )}
          className="min-w-0"
        >
          <ul className="min-w-0 space-y-0.5 font-mono">
            {preview.files.map((file) => (
              <li key={file.path} className="flex min-w-0 items-baseline gap-2">
                <span
                  className="w-3 shrink-0 font-semibold"
                  style={{ color: STATUS_COLORS[file.status] }}
                  aria-label={file.status}
                >
                  {STATUS_LABELS[file.status]}
                </span>
                <div className="min-w-0 break-all text-foreground">
                  {file.path}
                  {file.hasUnresolvedConflict ? (
                    <span className="ml-2 font-sans text-destructive">
                      {translate(
                        'auto.components.sidebar.DeleteWorktreeDirtyChangeHint.unresolvedConflict',
                        'Unresolved conflict'
                      )}
                    </span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
        {preview.remainingPathCount > 0 ? (
          <p className="mt-1 text-muted-foreground">
            {translate(
              'auto.components.sidebar.DeleteWorktreeDirtyChangeHint.moreLoadedPaths',
              'and {{value0}} more loaded paths',
              { value0: preview.remainingPathCount }
            )}
          </p>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  )
}
