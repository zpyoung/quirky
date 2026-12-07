import { useEffect, useMemo, useState } from 'react'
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
  ClosePreviewMember,
  ClosePreviewReview
} from '../../../../shared/fork-workstreams/workstream-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorkstreamsBridge } from '../../fork-workstreams/workstreams-bridge-access'
import { dispatchWorkstreamMutation } from '../../fork-workstreams/workstream-mutation-routing'
import { workstreamRepoLabel } from './WorkstreamBreadcrumb'
import { workstreamMemberLabel } from './workstream-member-label'

type PreviewState =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'ready'; members: ClosePreviewMember[] }

function isRemovable(entry: ClosePreviewMember): boolean {
  return entry.member.ownership === 'owned'
}

// an unknown count could hide work that exists only in the worktree
function isUnsafe(entry: ClosePreviewMember): boolean {
  return isRemovable(entry) && (entry.dirtyFileCount !== 0 || entry.unpushedCommitCount !== 0)
}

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
  if (!isRemovable(entry)) {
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
  repoLabel,
  name,
  checked,
  onCheckedChange
}: {
  entry: ClosePreviewMember
  repoLabel: string | null
  name: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const removable = isRemovable(entry)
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
        disabled={!removable}
        aria-label={translate(
          'components.fork-workstreams.dialogs.closeWorkstream.removeAria',
          'Remove {{name}}',
          { name }
        )}
        onCheckedChange={(next) => onCheckedChange(next === true)}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex min-w-0 items-center gap-2 text-sm">
          {repoLabel ? <Badge variant="hostContext">{repoLabel}</Badge> : null}
          <span className="truncate">{name}</span>
        </div>
        <div className="text-xs text-muted-foreground">{evidenceText(entry)}</div>
        {isUnsafe(entry) ? (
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
  const modalData = useAppStore((s) => s.modalData)
  const closeModal = useAppStore((s) => s.closeModal)
  const applyWorkstream = useAppStore((s) => s.applyWorkstream)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const repos = useAppStore((s) => s.repos)
  const worktreesByRepo = useAppStore((s) => s.worktreesByRepo)
  const folderWorkspaces = useAppStore((s) => s.folderWorkspaces)
  const workstreamId = typeof modalData.workstreamId === 'string' ? modalData.workstreamId : ''
  const workstreamName = useAppStore((s) => s.workstreamsById[workstreamId]?.name ?? workstreamId)
  const ownerAtOpen = useAppStore((s) => s.workstreamOwnerEnvironmentById[workstreamId] ?? null)
  // a successful remote close drops the owner entry, which must not re-route the open dialog
  const [ownerEnvironmentId] = useState(ownerAtOpen)
  const [preview, setPreview] = useState<PreviewState>({ status: 'loading' })
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set())
  const [submitting, setSubmitting] = useState(false)
  const [commitFailed, setCommitFailed] = useState(false)

  useEffect(() => {
    if (!workstreamId) {
      setPreview({ status: 'failed' })
      return
    }
    let cancelled = false
    dispatchWorkstreamMutation(ownerEnvironmentId, getWorkstreamsBridge(), 'closePreview', {
      id: workstreamId
    })
      .then((result) => {
        if (cancelled) {
          return
        }
        setChecked(
          new Set(
            result.members
              .filter((entry) => isRemovable(entry) && entry.preselectRemove)
              .map((entry) => entry.member.workspaceKey)
          )
        )
        setPreview({ status: 'ready', members: result.members })
      })
      .catch(() => {
        if (!cancelled) {
          setPreview({ status: 'failed' })
        }
      })
    return () => {
      cancelled = true
    }
  }, [workstreamId, ownerEnvironmentId])

  const worktreeById = useMemo(() => {
    const byId = new Map<string, Worktree>()
    for (const worktrees of Object.values(worktreesByRepo)) {
      for (const worktree of worktrees) {
        byId.set(worktree.id, worktree)
      }
    }
    return byId
  }, [worktreesByRepo])

  const members = useMemo(() => (preview.status === 'ready' ? preview.members : []), [preview])
  const removeCount = members.filter((entry) => checked.has(entry.member.workspaceKey)).length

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
    if (submitting) {
      return
    }
    setSubmitting(true)
    setCommitFailed(false)
    try {
      await dispatchWorkstreamMutation(ownerEnvironmentId, getWorkstreamsBridge(), 'closeCommit', {
        id: workstreamId,
        removeWorkspaceKeys: members
          .filter((entry) => isRemovable(entry) && checked.has(entry.member.workspaceKey))
          .map((entry) => entry.member.workspaceKey)
      })
    } catch {
      // a lost or timed-out reply can hide a close the host finished
      await applyWorkstream(workstreamId).catch(() => undefined)
      if (useAppStore.getState().workstreamsById[workstreamId] !== undefined) {
        setCommitFailed(true)
        setSubmitting(false)
        return
      }
      finishClosed()
      return
    }
    await applyWorkstream(workstreamId)
    finishClosed()
  }

  const confirmLabel = submitting
    ? translate('components.fork-workstreams.dialogs.closeWorkstream.closing', 'Closing…')
    : removeCount > 0
      ? translate(
          'components.fork-workstreams.dialogs.closeWorkstream.removeAndClose',
          'Remove {{count}} and close',
          { count: removeCount }
        )
      : translate('components.fork-workstreams.dialogs.closeWorkstream.close', 'Close workstream')

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeModal())}>
      <DialogContent className="sm:max-w-[600px]">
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
                repoLabel={workstreamRepoLabel(entry.member.repoIdentity, repos)}
                name={workstreamMemberLabel({
                  member: entry.member,
                  worktreeById,
                  folderWorkspaces
                })}
                checked={checked.has(entry.member.workspaceKey)}
                onCheckedChange={(next) => setMemberChecked(entry.member.workspaceKey, next)}
              />
            ))}
          </ul>
        ) : null}
        {commitFailed ? (
          <p role="alert" className="text-xs text-destructive">
            {translate(
              'components.fork-workstreams.dialogs.closeWorkstream.commitFailed',
              'Couldn’t close the workstream. Nothing was archived.'
            )}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeModal} disabled={submitting}>
            {translate('components.fork-workstreams.dialogs.closeWorkstream.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant={removeCount > 0 ? 'destructive' : 'default'}
            disabled={preview.status !== 'ready' || submitting}
            onClick={() => void commit()}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
