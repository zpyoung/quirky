// One chat's candidate checkpoints: pin the workspace as it stands, compare what taking one
// back would do, restore only the picked files after saying so, or copy a candidate out to a
// disposable folder. The host owns every decision; this dialog only asks and shows.

import { useCallback, useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type {
  PiCandidateExportView,
  PiCandidateList,
  PiCandidateObjectiveState,
  PiCandidateObjectiveView,
  PiCandidateView
} from '../../../../../shared/pi-candidate-checkpoint'
import {
  cleanupCandidateExport,
  exportCandidateCheckpoint,
  getCandidateObjectiveState,
  listCandidateCheckpoints,
  listCandidateExports,
  previewCandidateCheckpoint,
  promoteCandidateCheckpoint,
  recordCandidateCheckpoint,
  restoreCandidateCheckpoint,
  setCandidateObjective,
  type StructuredAgentSessionCandidateRestoreReply
} from '@/runtime/structured-agent-session-candidate-checkpoint-client'
import { CandidatePreviewSection } from './CandidatePreviewSection'
import {
  buildRestoreSelection,
  initialSelection,
  type ShownPreview
} from '../../../../../shared/pi-candidate-selection'
import {
  candidateRefusalWords,
  candidateRestoreWords,
  candidateRoleWords
} from './candidate-checkpoint-words'

type DialogProps = {
  target: RuntimeClientTarget
  sessionId: string
  supportsExport: boolean
  onClose: () => void
  returnFocus: () => void
}

/** The candidate list, its preview and restore, and its disposable copies. */
export function CandidateCheckpointsDialog({
  target,
  sessionId,
  supportsExport,
  onClose,
  returnFocus
}: DialogProps): React.JSX.Element {
  const [list, setList] = useState<PiCandidateList | null>(null)
  const [exports, setExports] = useState<readonly PiCandidateExportView[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<string | null>(null)
  const [preview, setPreview] = useState<ShownPreview | null>(null)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [includeNotOwned, setIncludeNotOwned] = useState(false)
  const [objectiveState, setObjectiveState] = useState<PiCandidateObjectiveState | null>(null)
  const [viewRevision, setViewRevision] = useState<string | null>(null)
  const [confirmingObjective, setConfirmingObjective] = useState(false)

  const reload = useCallback(async () => {
    const state = await getCandidateObjectiveState(target, sessionId)
    setObjectiveState(state)
    const viewed = viewRevision ?? state?.current.revision
    const [next, nextExports] = await Promise.all([
      listCandidateCheckpoints(target, sessionId, viewed),
      supportsExport ? listCandidateExports(target, sessionId, viewed) : Promise.resolve(null)
    ])
    setList(next)
    setExports(nextExports?.exports ?? [])
    setLoading(false)
    return next
  }, [sessionId, supportsExport, target, viewRevision])

  useEffect(() => {
    void reload()
  }, [reload])

  const run = useCallback(async (key: string, work: () => Promise<void>) => {
    setBusy(key)
    setOutcome(null)
    try {
      await work()
    } finally {
      setBusy(null)
    }
  }, [])

  const record = () =>
    void run('record', async () => {
      const reply = await recordCandidateCheckpoint(
        target,
        sessionId,
        objectiveState?.current.revision
      )
      setOutcome(
        reply.ok
          ? translate('components.chat.candidates.recorded', 'Recorded as candidate {{seq}}.', {
              seq: reply.candidate.reference.candidate
            })
          : candidateRefusalWords(reply.reason)
      )
      await reload()
    })

  const showPreview = (candidate: number) =>
    void run(`preview-${candidate}`, async () => {
      const reply = await previewCandidateCheckpoint(
        target,
        sessionId,
        candidate,
        viewRevision ?? objectiveState?.current.revision
      )
      if (!reply.ok) {
        setOutcome(candidateRefusalWords(reply.reason))
        return
      }
      setPreview(reply)
      setSelected(initialSelection(reply))
      setIncludeNotOwned(false)
    })

  const confirmRestore = () => {
    if (!preview) {
      return
    }
    const selection = buildRestoreSelection(preview, selected, includeNotOwned)
    if (!selection) {
      return
    }
    void run('restore', async () => {
      const reply: StructuredAgentSessionCandidateRestoreReply = await restoreCandidateCheckpoint(
        target,
        sessionId,
        {
          candidate: preview.reference.candidate,
          previewId: preview.previewId,
          objectiveRevision: preview.reference.objectiveRevision,
          paths: selection.paths,
          includeNotOwned: selection.includeNotOwned
        }
      )
      setOutcome(candidateRestoreWords(reply))
      setPreview(null)
      await reload()
    })
  }

  const exportCandidate = (candidate: number) =>
    void run(`export-${candidate}`, async () => {
      const reply = await exportCandidateCheckpoint(
        target,
        sessionId,
        candidate,
        viewRevision ?? objectiveState?.current.revision
      )
      setOutcome(
        reply.ok
          ? translate('components.chat.candidates.exported', 'Copy made at {{path}}.', {
              path: reply.export.path
            })
          : candidateRefusalWords(reply.reason)
      )
      await reload()
    })

  const cleanup = (candidateExport: PiCandidateExportView) =>
    void run(`cleanup-${candidateExport.id}`, async () => {
      const reply = await cleanupCandidateExport(target, sessionId, candidateExport.id)
      if (!reply.ok && reply.reason === 'changed') {
        setOutcome(
          translate(
            'components.chat.candidates.dirtyExport',
            'That copy holds new or changed files, so it stays. Remove those files yourself, then clean up again.'
          )
        )
        return
      }
      setOutcome(
        reply.ok
          ? translate('components.chat.candidates.cleaned', 'That copy is gone.')
          : candidateRefusalWords(reply.reason)
      )
      await reload()
    })

  const promote = (candidate: number) =>
    void run(`promote-${candidate}`, async () => {
      const reply = await promoteCandidateCheckpoint(
        target,
        sessionId,
        candidate,
        viewRevision ?? objectiveState?.current.revision
      )
      setOutcome(
        reply.ok
          ? translate(
              'components.chat.candidates.promoted',
              'Candidate {{seq}} is the best verified one now.',
              {
                seq: reply.candidate.reference.candidate
              }
            )
          : candidateRefusalWords(reply.reason)
      )
      await reload()
    })

  const startNewObjective = () =>
    void run('objective', async () => {
      if (!objectiveState) {
        return
      }
      const reply = await setCandidateObjective(target, sessionId, objectiveState.current.revision)
      setConfirmingObjective(false)
      if (!reply.ok) {
        setOutcome(candidateRefusalWords(reply.reason))
        return
      }
      setViewRevision(null)
      setPreview(null)
      setOutcome(
        translate(
          'components.chat.candidates.objectiveStarted',
          'New objective started. Earlier candidates stay under the previous objective.'
        )
      )
      await reload()
    })

  const restoreSelection = preview
    ? buildRestoreSelection(preview, selected, includeNotOwned)
    : null
  const newestFirst = [...(list?.candidates ?? [])].toReversed()

  const objectiveNameOf = (objective: PiCandidateObjectiveView): string =>
    objective.label ??
    (objective.seq === 0
      ? translate('components.chat.candidates.initialObjective', 'Initial objective')
      : translate('components.chat.candidates.objectiveNumber', 'Objective {{seq}}', {
          seq: objective.seq
        }))

  const candidateRow = (candidate: PiCandidateView): React.JSX.Element => {
    const seq = candidate.reference.candidate
    const viewOnly = candidate.recovery.state !== 'full'
    return (
      <li key={seq} className="flex flex-col gap-1 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">
            {translate('components.chat.candidates.number', 'Candidate {{seq}}', {
              seq
            })}
          </span>
          {candidate.roles.map((role) => (
            <Badge key={role} variant="outline">
              {candidateRoleWords(role)}
            </Badge>
          ))}
          <span className="text-xs text-muted-foreground">
            {new Date(candidate.at).toLocaleString()}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          {candidate.verification
            ? translate('components.chat.candidates.verified', 'Verified: {{ref}} ({{status}})', {
                ref: candidate.verification.ref,
                status: candidate.verification.status
              })
            : translate('components.chat.candidates.unverified', 'No verification yet.')}
          {candidate.restoredFrom !== null
            ? ` ${translate('components.chat.candidates.restoredFrom', 'Taken back to candidate {{seq}}.', { seq: candidate.restoredFrom })}`
            : ''}
        </p>
        {viewOnly ? (
          <p className="text-xs text-muted-foreground">
            {translate('components.chat.candidates.viewOnlyNote', 'View only.')}
            {candidate.recovery.reasons.length > 0
              ? ` ${candidate.recovery.reasons.join(' ')}`
              : ''}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {!viewOnly ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy !== null}
              onClick={() => showPreview(seq)}
            >
              {busy === `preview-${seq}` ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {translate('components.chat.candidates.preview', 'Preview restore')}
            </Button>
          ) : null}
          {!viewOnly ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy !== null}
              onClick={() => promote(seq)}
            >
              {translate('components.chat.candidates.promote', 'Mark best verified')}
            </Button>
          ) : null}
          {supportsExport && !viewOnly ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy !== null}
              onClick={() => exportCandidate(seq)}
            >
              {busy === `export-${seq}` ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : null}
              {translate('components.chat.candidates.export', 'Copy out')}
            </Button>
          ) : null}
        </div>
      </li>
    )
  }

  return (
    <Dialog open onOpenChange={(next) => !next && busy === null && onClose()}>
      <DialogContent
        scrollable
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus()
        }}
        className="max-h-[85vh] overflow-y-auto scrollbar-sleek"
      >
        <DialogHeader>
          <DialogTitle>
            {translate('components.chat.candidates.title', 'Candidate checkpoints')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'components.chat.candidates.description',
              'Workspace states pinned for this chat. Taking one back changes files only: the chat stays where it is.'
            )}
          </DialogDescription>
        </DialogHeader>
        <div aria-live="polite" className="flex flex-col gap-1">
          {loading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              {translate('components.chat.candidates.loading', 'Loading candidates')}
            </p>
          ) : null}
          {!loading && list === null ? (
            <p className="text-sm text-muted-foreground">
              {translate('components.chat.candidates.loadFailed', "Couldn't load candidates.")}
            </p>
          ) : null}
          {outcome ? <p className="text-sm">{outcome}</p> : null}
        </div>
        {objectiveState ? (
          <div className="flex flex-col gap-1">
            <p className="text-xs text-muted-foreground">
              {translate('components.chat.candidates.objective', 'Objective: {{name}}', {
                name: objectiveNameOf(
                  objectiveState.objectives.find(
                    (objective) => objective.revision === objectiveState.current.revision
                  ) ?? objectiveState.current
                )
              })}
            </p>
            {viewRevision !== null && viewRevision !== objectiveState.current.revision ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs text-muted-foreground">
                  {translate(
                    'components.chat.candidates.viewingEarlier',
                    'Viewing an earlier objective. Its candidates stay browsable and copyable.'
                  )}
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={busy !== null}
                  onClick={() => {
                    setViewRevision(null)
                    setPreview(null)
                  }}
                >
                  {translate(
                    'components.chat.candidates.backToCurrent',
                    'Back to current objective'
                  )}
                </Button>
              </div>
            ) : confirmingObjective ? (
              <div className="flex flex-col gap-1">
                <p className="text-xs text-muted-foreground">
                  {translate(
                    'components.chat.candidates.confirmObjective',
                    'Start a new objective? Candidates, verification and restores stay under the current one; the new objective starts empty.'
                  )}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy !== null}
                    onClick={() => setConfirmingObjective(false)}
                  >
                    {translate('components.chat.candidates.cancelPreview', 'Cancel')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    disabled={busy !== null}
                    onClick={startNewObjective}
                  >
                    {busy === 'objective' ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : null}
                    {translate('components.chat.candidates.startObjective', 'Start new objective')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={busy !== null}
                  onClick={() => setConfirmingObjective(true)}
                >
                  {translate('components.chat.candidates.newObjective', 'Start a new objective')}
                </Button>
                {objectiveState.objectives
                  .filter((objective) => objective.revision !== objectiveState.current.revision)
                  .map((objective) => (
                    <Button
                      key={objective.revision}
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={busy !== null}
                      onClick={() => {
                        setViewRevision(objective.revision)
                        setPreview(null)
                      }}
                    >
                      {translate(
                        'components.chat.candidates.earlierObjective',
                        'Earlier: {{name}}',
                        {
                          name: objectiveNameOf(objective)
                        }
                      )}
                    </Button>
                  ))}
              </div>
            )}
          </div>
        ) : null}
        {!loading && list !== null && newestFirst.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {translate(
              'components.chat.candidates.empty',
              'No candidates yet. Record one to pin the files as they stand.'
            )}
          </p>
        ) : null}
        {newestFirst.length > 0 ? (
          <ul
            className="divide-y divide-border"
            aria-label={translate('components.chat.candidates.listLabel', 'Candidates')}
          >
            {newestFirst.map(candidateRow)}
          </ul>
        ) : null}
        {preview ? (
          <div className="flex flex-col gap-2 rounded-md border border-border p-3">
            <h3 className="text-sm font-medium">
              {translate('components.chat.candidates.previewTitle', 'Restoring candidate {{seq}}', {
                seq: preview.reference.candidate
              })}
            </h3>
            <CandidatePreviewSection
              preview={preview}
              selected={selected}
              includeNotOwned={includeNotOwned}
              disabled={busy !== null}
              onToggle={(path, checked) =>
                setSelected((current) => {
                  const next = new Set(current)
                  if (checked) {
                    next.add(path)
                  } else {
                    next.delete(path)
                  }
                  return next
                })
              }
              onIncludeNotOwned={setIncludeNotOwned}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy !== null}
                onClick={() => setPreview(null)}
              >
                {translate('components.chat.candidates.cancelPreview', 'Cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy !== null || restoreSelection === null}
                aria-disabled={restoreSelection === null}
                onClick={confirmRestore}
              >
                {busy === 'restore' ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : null}
                {translate('components.chat.candidates.confirmRestore', 'Restore picked files')}
              </Button>
            </div>
          </div>
        ) : null}
        {supportsExport && exports.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">
              {translate('components.chat.candidates.exportsTitle', 'Disposable copies')}
            </h3>
            <ul
              className="divide-y divide-border"
              aria-label={translate('components.chat.candidates.exportsLabel', 'Disposable copies')}
            >
              {exports.map((candidateExport) => (
                <li key={candidateExport.id} className="flex flex-col gap-1 py-2">
                  <p className="text-xs break-all">{candidateExport.path}</p>
                  <p className="text-xs text-muted-foreground">
                    {translate('components.chat.candidates.exportOf', 'Copy of candidate {{seq}}', {
                      seq: candidateExport.candidate
                    })}
                    {candidateExport.cleanedAt !== null
                      ? ` · ${translate('components.chat.candidates.exportCleaned', 'cleaned up')}`
                      : ''}
                  </p>
                  {candidateExport.cleanedAt === null ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={busy !== null}
                      onClick={() => cleanup(candidateExport)}
                    >
                      {translate('components.chat.candidates.cleanup', 'Clean up copy')}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={busy !== null} onClick={onClose}>
            {translate('components.chat.candidates.close', 'Close')}
          </Button>
          <Button
            type="button"
            disabled={
              loading ||
              busy !== null ||
              (viewRevision !== null &&
                objectiveState !== null &&
                viewRevision !== objectiveState.current.revision)
            }
            aria-busy={busy === 'record'}
            onClick={record}
          >
            {busy === 'record' ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : null}
            {translate('components.chat.candidates.record', 'Record candidate now')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
