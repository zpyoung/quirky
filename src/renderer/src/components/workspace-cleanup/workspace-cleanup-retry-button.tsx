import React from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { isImeCompositionKeyDown } from '@/lib/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../shared/workspace-cleanup-host-identity'
import { getWorkspaceCleanupCandidateAccessibleName } from './workspace-cleanup-host-label'
import { findWorkspaceCleanupFocusFallback } from './workspace-cleanup-confirm-opener-focus'
import { isWorkspaceCleanupRemovalBusy } from './workspace-cleanup-removal-candidates'

export function WorkspaceCleanupRetryButton({
  candidate,
  onConfirm
}: {
  candidate: WorkspaceCleanupCandidate
  onConfirm: (candidate: WorkspaceCleanupCandidate) => void
}): React.JSX.Element {
  const [open, setOpen] = React.useState(false)
  const opener = React.useRef<HTMLButtonElement>(null)
  const cancelRef = React.useRef<HTMLButtonElement>(null)
  const submitted = React.useRef(false)
  const parentDialog = React.useRef<Element | null>(null)
  const title = translate('components.workspace.cleanup.browse.deleteAnyway', 'Delete anyway')
  const busy = useAppStore((state) =>
    isWorkspaceCleanupRemovalBusy(candidate, state.deleteStateByWorktreeId)
  )
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) {
          parentDialog.current = opener.current?.closest('[role="dialog"]') ?? null
          submitted.current = false
        }
        setOpen(nextOpen)
      }}
    >
      <DialogTrigger asChild>
        <Button
          ref={opener}
          variant="destructive-chip"
          size="xs"
          disabled={busy}
          data-workspace-cleanup-retry={getWorkspaceCleanupCandidateIdentity(candidate)}
        >
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent
        size="compact"
        surface="security"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          cancelRef.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          if (submitted.current) {
            event.preventDefault()
            requestAnimationFrame(() => {
              if (
                parentDialog.current?.isConnected &&
                !parentDialog.current.contains(document.activeElement)
              ) {
                findWorkspaceCleanupFocusFallback(parentDialog.current)?.focus()
              }
            })
            return
          }
          if (opener.current?.isConnected && !opener.current.disabled) {
            return
          }
          const fallback =
            parentDialog.current && findWorkspaceCleanupFocusFallback(parentDialog.current)
          if (fallback) {
            event.preventDefault()
            fallback.focus()
          }
        }}
        onKeyDown={(event) => {
          if (
            event.key === 'Escape' &&
            !event.defaultPrevented &&
            !isImeCompositionKeyDown(event)
          ) {
            event.preventDefault()
            event.stopPropagation()
            setOpen(false)
          }
        }}
      >
        <DialogHeader>
          <DialogTitle size="compact">{title}</DialogTitle>
          <DialogDescription size="compact">
            {translate(
              'components.workspace.cleanup.confirm.retryDescription',
              'This permanently deletes {{name}} and its local files.',
              { name: getWorkspaceCleanupCandidateAccessibleName(candidate) }
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button ref={cancelRef} variant="ghost">
              {translate('common.cancel', 'Cancel')}
            </Button>
          </DialogClose>
          <DialogClose asChild>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => {
                submitted.current = true
                onConfirm(candidate)
              }}
            >
              {translate(
                'components.workspace.cleanup.confirm.deletePermanently',
                'Delete permanently'
              )}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
