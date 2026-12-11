import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type {
  ClosePreview,
  ClosePreviewMember,
  ClosePreviewReview
} from '../../../../shared/fork-workstreams/workstream-types'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import {
  closePreviewMemberLabel,
  closeRemovalKeys,
  initialCloseRemoval,
  isRemovableCloseMember,
  isUnsafeCloseMember
} from '../../../../shared/fork-workstreams/close-workstream-selection'
import { getWorkstreamsBridge } from '../../fork-workstreams/workstreams-bridge-access'
import { dispatchWorkstreamMutation } from '../../fork-workstreams/workstream-mutation-routing'

type PreviewState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; result: ClosePreview }

function reviewText(review: ClosePreviewReview): string {
  switch (review) {
    case 'open':
      return translate('components.fork-workstreams.dialogs.closeWorkstream.prOpen', 'PR open')
    case 'draft':
      return translate('components.fork-workstreams.dialogs.closeWorkstream.prDraft', 'PR draft')
    case 'merged':
      return translate('components.fork-workstreams.dialogs.closeWorkstream.prMerged', 'PR merged')
    case 'closed':
      return translate('components.fork-workstreams.dialogs.closeWorkstream.prClosed', 'PR closed')
    case 'unknown':
      return translate(
        'components.fork-workstreams.dialogs.closeWorkstream.prUnknown',
        'PR state unknown'
      )
    case 'none':
      return translate('components.fork-workstreams.dialogs.closeWorkstream.prNone', 'No PR')
  }
}

function dirtyText(count: number | 'unknown'): string {
  if (count === 'unknown') {
    return translate(
      'components.fork-workstreams.dialogs.closeWorkstream.dirtyUnknown',
      'changes unknown'
    )
  }
  if (count === 0) {
    return translate('components.fork-workstreams.dialogs.closeWorkstream.clean', 'clean')
  }
  return count === 1
    ? translate(
        'components.fork-workstreams.dialogs.closeWorkstream.dirty_one',
        '{{count}} modified file',
        { count }
      )
    : translate(
        'components.fork-workstreams.dialogs.closeWorkstream.dirty_other',
        '{{count}} modified files',
        { count }
      )
}

function unpushedText(count: number | 'unknown'): string {
  if (count === 'unknown') {
    return translate(
      'components.fork-workstreams.dialogs.closeWorkstream.unpushedUnknown',
      'unpushed commits unknown'
    )
  }
  if (count === 0) {
    return translate(
      'components.fork-workstreams.dialogs.closeWorkstream.unpushedNone',
      'no unpushed commits'
    )
  }
  return count === 1
    ? translate(
        'components.fork-workstreams.dialogs.closeWorkstream.unpushed_one',
        '{{count}} unpushed commit',
        { count }
      )
    : translate(
        'components.fork-workstreams.dialogs.closeWorkstream.unpushed_other',
        '{{count}} unpushed commits',
        { count }
      )
}

function evidenceText(entry: ClosePreviewMember): string {
  if (!isRemovableCloseMember(entry)) {
    return translate(
      'components.fork-workstreams.dialogs.closeWorkstream.attachedNote',
      'Attached, not created by this workstream'
    )
  }
  return [
    reviewText(entry.review),
    dirtyText(entry.dirtyFileCount),
    unpushedText(entry.unpushedCommitCount)
  ].join(' · ')
}

function CloseMemberRow({
  entry,
  checked,
  canRemove,
  onCheckedChange
}: {
  entry: ClosePreviewMember
  checked: boolean
  canRemove: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const name =
    closePreviewMemberLabel(entry) ??
    translate(
      'components.fork-workstreams.dialogs.closeWorkstream.memberNameUnavailable',
      'Workspace name unavailable'
    )
  const badge = entry.member.workspaceKey.startsWith('folder:')
    ? translate('components.fork-workstreams.dialogs.closeWorkstream.folder', 'Folder')
    : entry.repoLabel?.trim() ||
      translate(
        'components.fork-workstreams.dialogs.closeWorkstream.repoLabelUnavailable',
        'Repository unavailable'
      )
  const removable = isRemovableCloseMember(entry)
  const action = !removable
    ? translate('components.fork-workstreams.dialogs.closeWorkstream.detachOnly', 'Detach only')
    : checked
      ? translate('components.fork-workstreams.dialogs.closeWorkstream.remove', 'Remove')
      : translate('components.fork-workstreams.dialogs.closeWorkstream.keep', 'Keep')
  return (
    <li className="flex items-start gap-3 rounded-md border border-border px-3 py-2.5">
      <Checkbox
        className="mt-0.5"
        checked={checked}
        disabled={!canRemove}
        aria-label={translate(
          'components.fork-workstreams.dialogs.closeWorkstream.removeAria',
          'Remove {{name}}',
          { name }
        )}
        onCheckedChange={(next) => onCheckedChange(next === true)}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Badge variant="hostContext" className="max-w-1/2">
            <span className="truncate">{badge}</span>
          </Badge>
          <span className="truncate">{name}</span>
        </div>
        <div className="text-xs text-muted-foreground">{evidenceText(entry)}</div>
        {isUnsafeCloseMember(entry) ? (
          <div
            role="note"
            className="flex items-start gap-2 rounded-md border border-status-warning-border bg-status-warning-background px-2.5 py-2 text-xs text-status-warning-foreground"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {translate(
                'components.fork-workstreams.dialogs.closeWorkstream.unsafeWarning',
                'This work exists only in this worktree. Leave it unchecked to keep it; it stays on disk, detached from the workstream.'
              )}
            </span>
          </div>
        ) : null}
      </div>
      <span className="shrink-0 pt-0.5 text-xs text-muted-foreground">{action}</span>
    </li>
  )
}

/** Review each member's state, choose which worktrees to remove, then archive the workstream. */
export default function CloseWorkstreamDialog(): React.JSX.Element {
  const workstreamId = useAppStore((s) => s.modalData.workstreamId)
  const id = typeof workstreamId === 'string' ? workstreamId : ''
  return <CloseWorkstreamPreview key={id} workstreamId={id} />
}

function CloseWorkstreamPreview({ workstreamId }: { workstreamId: string }): React.JSX.Element {
  const closeModal = useAppStore((s) => s.closeModal)
  const applyWorkstream = useAppStore((s) => s.applyWorkstream)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const currentName = useAppStore((s) => s.workstreamsById[workstreamId]?.name)
  const currentOwner = useAppStore((s) => s.workstreamOwnerEnvironmentById[workstreamId] ?? null)
  // A dropped or replaced owner must not retarget an already open confirmation.
  const [{ nameAtOpen, ownerEnvironmentId, pairingRevision }] = useState(() => ({
    nameAtOpen: currentName ?? workstreamId,
    ownerEnvironmentId: currentOwner,
    pairingRevision: currentOwner === null ? undefined : getRuntimeEnvironmentRevision(currentOwner)
  }))
  const ownerStillSelected = currentName !== undefined && currentOwner === ownerEnvironmentId
  const [ownerPreview, setPreview] = useState<PreviewState>({ status: 'loading' })
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [submitting, setSubmitting] = useState(false)
  const [commitFailed, setCommitFailed] = useState(false)

  useEffect(() => {
    if (!ownerStillSelected) {
      setPreview({ status: 'failed' })
      return
    }
    setPreview({ status: 'loading' })
    let cancelled = false
    dispatchWorkstreamMutation(
      ownerEnvironmentId,
      getWorkstreamsBridge(),
      'closePreview',
      { id: workstreamId, reviewVersion: 1 },
      pairingRevision === undefined
        ? undefined
        : { expectedEnvironmentPairingRevision: pairingRevision }
    )
      .then((result) => {
        if (cancelled) {
          return
        }
        const allowed = new Set(result.review?.removableWorkspaceKeys)
        setChecked(
          initialCloseRemoval(result.members.filter((row) => allowed.has(row.member.workspaceKey)))
        )
        setPreview({ status: 'ready', result })
      })
      .catch(() => {
        if (!cancelled) {
          setPreview({ status: 'failed' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [workstreamId, ownerEnvironmentId, ownerStillSelected, pairingRevision])

  const preview = ownerStillSelected ? ownerPreview : { status: 'failed' as const }
  const members = preview.status === 'ready' ? preview.result.members : []
  const review =
    preview.status === 'ready' &&
    preview.result.review?.version === 1 &&
    preview.result.review.workstreamId === workstreamId
      ? preview.result.review
      : undefined
  const workstreamName = review?.workstreamName ?? (ownerStillSelected ? currentName : nameAtOpen)
  const allowedRemovals = new Set(review?.removableWorkspaceKeys)
  const removeWorkspaceKeys = closeRemovalKeys(members, checked).filter((key) =>
    allowedRemovals.has(key)
  )

  const setMemberChecked = (key: string, next: boolean): void => {
    setChecked((current) => {
      const updated = new Set(current)
      if (next) {
        updated.add(key)
      } else {
        updated.delete(key)
      }
      return updated
    })
  }

  const finishClosed = (): void => {
    closeModal()
    // the archive page lists only this host's workstreams
    if (ownerEnvironmentId === null) {
      setActiveView('workstreams-archive')
      return
    }
    toast.success(
      translate(
        'components.fork-workstreams.dialogs.closeWorkstream.closedRemote',
        'Closed {{name}}',
        {
          name: workstreamName
        }
      )
    )
  }

  const commit = async (): Promise<void> => {
    if (submitting || commitFailed || !review) {
      return
    }
    const { runtimeId, token } = review
    const assertOwner = (): void => {
      const state = useAppStore.getState()
      if (
        state.modalData.workstreamId !== workstreamId ||
        state.workstreamsById[workstreamId] === undefined ||
        (state.workstreamOwnerEnvironmentById[workstreamId] ?? null) !== ownerEnvironmentId ||
        (ownerEnvironmentId !== null &&
          getRuntimeEnvironmentRevision(ownerEnvironmentId) !== pairingRevision)
      ) {
        throw new Error('The Workstream owner changed')
      }
    }
    setSubmitting(true)
    try {
      await dispatchWorkstreamMutation(
        ownerEnvironmentId,
        getWorkstreamsBridge(),
        'closeReviewed',
        { id: workstreamId, removeWorkspaceKeys, review: { runtimeId, token } },
        {
          expectedEnvironmentRuntimeId: runtimeId,
          expectedEnvironmentPairingRevision: pairingRevision,
          beforeSend: assertOwner
        }
      )
    } catch {
      setCommitFailed(true)
      setSubmitting(false)
      return
    }
    await applyWorkstream(workstreamId).catch(() => undefined)
    finishClosed()
  }

  const confirmLabel = submitting
    ? translate('components.fork-workstreams.dialogs.closeWorkstream.closing', 'Closing…')
    : removeWorkspaceKeys.length > 0
      ? translate(
          'components.fork-workstreams.dialogs.closeWorkstream.removeAndClose',
          'Remove {{count}} and close',
          { count: removeWorkspaceKeys.length }
        )
      : translate('components.fork-workstreams.dialogs.closeWorkstream.close', 'Close workstream')

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeModal())}>
      <DialogContent surface="security" className="sm:max-w-[600px]">
        <DialogHeader>
          <DialogTitle>
            {translate(
              'components.fork-workstreams.dialogs.closeWorkstream.title',
              'Close {{name}}',
              {
                name: workstreamName
              }
            )}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.fork-workstreams.dialogs.closeWorkstream.description',
              'Checked worktrees are removed. The workstream and its folder are archived, so you can reopen it later.'
            )}
          </DialogDescription>
        </DialogHeader>
        {preview.status === 'loading' ? (
          <p role="status" className="text-sm text-muted-foreground">
            {translate(
              'components.fork-workstreams.dialogs.closeWorkstream.loading',
              'Checking each worktree…'
            )}
          </p>
        ) : null}
        {preview.status === 'failed' ? (
          <p role="alert" className="text-sm text-destructive">
            {translate(
              'components.fork-workstreams.dialogs.closeWorkstream.loadFailed',
              'Couldn’t check the worktrees.'
            )}
          </p>
        ) : null}
        {preview.status === 'ready' && !review ? (
          <p role="alert" className="text-sm text-destructive">
            {translate(
              'components.fork-workstreams.dialogs.closeWorkstream.reviewUnavailable',
              'This host can show the preview but cannot confirm it safely. Update the owning host to close this workstream.'
            )}
          </p>
        ) : null}
        {preview.status === 'ready' && members.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {translate(
              'components.fork-workstreams.dialogs.closeWorkstream.noMembers',
              'This workstream has no worktrees.'
            )}
          </p>
        ) : null}
        {members.length > 0 ? (
          <ul className="scrollbar-sleek max-h-[50vh] space-y-2 overflow-y-auto">
            {members.map((entry) => (
              <CloseMemberRow
                key={entry.member.workspaceKey}
                entry={entry}
                checked={
                  allowedRemovals.has(entry.member.workspaceKey) &&
                  checked.has(entry.member.workspaceKey)
                }
                canRemove={
                  !submitting && !commitFailed && allowedRemovals.has(entry.member.workspaceKey)
                }
                onCheckedChange={(next) => setMemberChecked(entry.member.workspaceKey, next)}
              />
            ))}
          </ul>
        ) : null}
        {commitFailed ? (
          <p role="alert" className="text-xs text-destructive">
            {translate(
              'components.fork-workstreams.dialogs.closeWorkstream.reviewNotConfirmed',
              'The close was not confirmed. Check the workstream before opening a new review.'
            )}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeModal} disabled={submitting}>
            {translate('components.fork-workstreams.dialogs.closeWorkstream.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant={removeWorkspaceKeys.length > 0 ? 'destructive' : 'default'}
            disabled={!review || submitting || commitFailed}
            onClick={() => void commit()}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
