import { useId, useState } from 'react'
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
import type {
  LoopRestorePreview,
  LoopRestoreRecord,
  RestoreFile
} from '../../../../shared/fork-loops/loop-checkpoint'
import type { LoopRaceView } from '../../../../shared/fork-loops/loop-race'
import type { LoopHost } from '../loop-host'
import { loopHostApi } from '../loop-host-api'
import { raceFailureMessage } from './race-refusal-text'
import { raceReasonText, raceStateText, uncheckedMixText } from './race-text'
import { useLoopHostRead } from './use-loop-host-read'

function changeText(change: NonNullable<RestoreFile['change']>): string {
  switch (change) {
    case 'replace':
      return translate('fork.loops.adaptive.restore.change.replace', 'Replace')
    case 'create':
      return translate('fork.loops.adaptive.restore.change.create', 'Create')
    case 'remove':
      return translate('fork.loops.adaptive.restore.change.remove', 'Remove')
  }
}

function ownerText(owner: RestoreFile['owner']): string {
  switch (owner) {
    case 'loop':
      return translate('fork.loops.adaptive.restore.owner.loop', 'Changed by the loop')
    case 'other':
      return translate('fork.loops.adaptive.restore.owner.other', 'Changed by someone else')
    case 'mixed':
      return translate(
        'fork.loops.adaptive.restore.owner.mixed',
        'Changed by the loop and someone else'
      )
    case 'unknown':
      return translate('fork.loops.adaptive.restore.owner.unknown', 'Not known who changed it')
  }
}

function canRestore({ state, change }: Pick<RestoreFile, 'state' | 'change'>): boolean {
  return state !== 'blocked' && change !== null
}

function FileRow({
  file: { path, change, owner, state, reason },
  checked,
  disabled,
  onCheckedChange
}: {
  file: RestoreFile
  checked: boolean
  disabled: boolean
  onCheckedChange: (checked: boolean) => void
}): React.JSX.Element {
  const id = useId()
  return (
    <li className="flex items-start gap-2 text-xs">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled || !canRestore({ state, change })}
        onCheckedChange={(next) => onCheckedChange(next === true)}
      />
      <label htmlFor={id} className="min-w-0 flex-1 space-y-0.5">
        <span className="block font-mono break-all">{path}</span>
        <span className="block text-muted-foreground">
          {[...(change === null ? [] : [changeText(change)]), ownerText(owner)].join(' · ')}
        </span>
        {reason === null ? null : (
          <span className="block break-words text-status-warning-foreground">{reason}</span>
        )}
      </label>
    </li>
  )
}

function PreviewDetails({ preview }: { preview: LoopRestorePreview }): React.JSX.Element {
  const { diff, diffTruncated, effects, recovery } = preview
  const diffLabel = translate('fork.loops.adaptive.restore.diff', 'What changes')
  return (
    <>
      {recovery.reasons.length === 0 ? null : (
        <div className="space-y-0.5 text-xs text-status-warning-foreground">
          <p>{translate('fork.loops.adaptive.restore.notSaved', 'Not everything was saved')}</p>
          <ul className="list-disc pl-4">
            {recovery.reasons.map((reason) => (
              <li key={reason} className="break-words">
                {reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {effects.length === 0 ? null : (
        <div className="space-y-0.5 text-xs text-status-warning-foreground">
          <p>
            {translate('fork.loops.adaptive.restore.cannotUndo', 'Not undone by restoring files')}
          </p>
          <ul className="list-disc pl-4">
            {effects.map(({ seq, description }) => (
              <li key={seq} className="break-words">
                {description}
              </li>
            ))}
          </ul>
        </div>
      )}
      {diff === '' ? null : (
        <div className="space-y-1">
          <h4 className="text-xs text-muted-foreground">{diffLabel}</h4>
          <pre
            tabIndex={0}
            aria-label={diffLabel}
            className="scrollbar-sleek max-h-48 overflow-auto rounded-md bg-muted p-2 font-mono text-[11px] break-all whitespace-pre-wrap"
          >
            {diff}
          </pre>
          {diffTruncated ? (
            <p className="text-xs text-muted-foreground">
              {translate('fork.loops.adaptive.restore.diffTruncated', 'The rest is not shown.')}
            </p>
          ) : null}
        </div>
      )}
    </>
  )
}

function restoreLabel(count: number): string {
  return count === 1
    ? translate('fork.loops.adaptive.restore.apply_one', 'Restore 1 file')
    : translate('fork.loops.adaptive.restore.apply_other', 'Restore {{count}} files', { count })
}

function applyLabel(count: number): string {
  return count === 1
    ? translate('fork.loops.adaptive.races.apply.files_one', 'Apply 1 file')
    : translate('fork.loops.adaptive.races.apply.files_other', 'Apply {{count}} files', { count })
}

function restoredText(count: number): string {
  return count === 1
    ? translate('fork.loops.adaptive.restore.applied_one', 'Restored 1 file.')
    : translate('fork.loops.adaptive.restore.applied_other', 'Restored {{count}} files.', { count })
}

function unrestoredText({ state, reason, differs }: LoopRestoreRecord): string {
  const outcome =
    state === 'rolled-back'
      ? translate(
          'fork.loops.adaptive.restore.rolledBack',
          'Restored nothing and put every file back.'
        )
      : state === 'conflict'
        ? translate('fork.loops.adaptive.restore.conflict', 'Restored nothing.')
        : translate('fork.loops.adaptive.restore.unfinished', "The restore hasn't finished.")
  return [
    outcome,
    ...(reason === null ? [] : [reason]),
    ...(differs.length === 0
      ? []
      : [
          translate('fork.loops.adaptive.restore.differs', 'Left as they are now: {{files}}.', {
            files: differs.join(', ')
          })
        ])
  ].join(' ')
}

type Outcome = { isRestored: boolean; message: string }

function restoreOutcome(record: LoopRestoreRecord): Outcome {
  return record.state === 'applied'
    ? { isRestored: true, message: restoredText(record.files.length) }
    : { isRestored: false, message: unrestoredText(record) }
}

function raceOutcome(race: LoopRaceView): Outcome {
  const reason = raceReasonText(race)
  return {
    isRestored: race.state === 'applied',
    message: [raceStateText(race), ...(reason === null ? [] : [reason])].join(' ')
  }
}

/** The race whose result this is, as the person saw it. It answers the race instead of the loop. */
export type AppliedRaceResult = Pick<LoopRaceView, 'id' | 'revision'> & { lane: number }

/** Shows what restoring a checkpoint would do, then does it for the files that are ticked. */
export function LoopRestoreDialog({
  loopId,
  checkpoint,
  host,
  race,
  onRestored,
  onClose
}: {
  loopId: string
  checkpoint: number
  host: LoopHost
  race?: AppliedRaceResult
  /** Called once the host answered, because even a refused restore can change what it lists. */
  onRestored: () => void
  onClose: () => void
}): React.JSX.Element {
  const [round, setRound] = useState(0)
  /** Files ticked against their default, by path. */
  const [ticked, setTicked] = useState<ReadonlyMap<string, boolean>>(new Map())
  const [sending, setSending] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const { status, data: preview } = useLoopHostRead(
    host,
    `${loopId}:${checkpoint}:${round}`,
    (api) => api.previewRestore(loopId, checkpoint)
  )
  // a race only ever writes the files it still owns
  const isAllowed = (file: RestoreFile): boolean =>
    canRestore(file) && (race === undefined || file.state === 'ready')
  const isChecked = (file: RestoreFile): boolean =>
    isAllowed(file) && (ticked.get(file.path) ?? file.state === 'ready')
  const selected = preview?.files.filter(isChecked) ?? []
  const isRestored = outcome?.isRestored === true
  const isMix = race !== undefined && selected.length < (preview?.files.length ?? 0)
  const canApply = status === 'ready' && outcome === null && host.blocked === null

  const apply = async (): Promise<void> => {
    if (!preview || !host.target) {
      return
    }
    setSending(true)
    try {
      const api = loopHostApi(host.target)
      const selection = {
        checkpoint,
        token: preview.token,
        paths: selected.map(({ path }) => path)
      }
      setOutcome(
        race
          ? raceOutcome(
              await api.answerRace({
                loopId,
                raceId: race.id,
                revision: race.revision,
                answer: { kind: 'apply', ...selection }
              })
            )
          : restoreOutcome(
              await api.applyRestore(loopId, {
                ...selection,
                ...(selected.some(({ state }) => state !== 'ready')
                  ? { includeNotOwned: true }
                  : {})
              })
            )
      )
    } catch (caught) {
      setOutcome({ isRestored: false, message: raceFailureMessage(caught) })
    } finally {
      setSending(false)
      onRestored()
    }
  }
  const previewAgain = (): void => {
    setOutcome(null)
    setTicked(new Map())
    setRound((count) => count + 1)
  }

  return (
    <Dialog
      open
      onOpenChange={(isOpen) => {
        if (!isOpen && !sending) {
          onClose()
        }
      }}
    >
      <DialogContent surface="security" className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {race
              ? translate(
                  'fork.loops.adaptive.races.apply.title',
                  'Apply the result of worker {{n}}',
                  { n: race.lane }
                )
              : translate(
                  'fork.loops.adaptive.restore.title',
                  'Restore checkpoint {{checkpoint}}',
                  { checkpoint }
                )}
          </DialogTitle>
          <DialogDescription>
            {race
              ? translate(
                  'fork.loops.adaptive.races.apply.description',
                  'Nothing changes until you apply. Files that changed since the race started stay as they are.'
                )
              : translate(
                  'fork.loops.adaptive.restore.description',
                  'Nothing changes until you restore. Files that the loop did not change are not ticked.'
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="scrollbar-sleek max-h-[60vh] space-y-3 overflow-y-auto">
          {status === 'loading' ? (
            <p role="status" className="text-xs text-muted-foreground">
              {translate('fork.loops.adaptive.read.loading', 'Loading…')}
            </p>
          ) : null}
          {status === 'failed' ? (
            <p role="alert" className="text-xs text-destructive">
              {translate('fork.loops.adaptive.read.failed', 'Could not load this from the host.')}
            </p>
          ) : null}
          {outcome === null ? null : isRestored ? (
            <p role="status" className="text-xs">
              {outcome.message}
            </p>
          ) : (
            <p role="alert" className="text-xs break-words text-destructive">
              {outcome.message}
            </p>
          )}
          {canApply && preview ? (
            <>
              {preview.files.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {translate('fork.loops.adaptive.restore.nothing', 'These files already match.')}
                </p>
              ) : (
                <ul className="space-y-2">
                  {preview.files.map((file) => (
                    <FileRow
                      key={file.path}
                      file={file}
                      checked={isChecked(file)}
                      disabled={sending || !isAllowed(file)}
                      onCheckedChange={(checked) =>
                        setTicked(new Map(ticked).set(file.path, checked))
                      }
                    />
                  ))}
                </ul>
              )}
              {isMix ? (
                <p className="text-xs text-status-warning-foreground">{uncheckedMixText()}</p>
              ) : null}
              <PreviewDetails preview={preview} />
            </>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" disabled={sending} onClick={onClose}>
            {outcome === null
              ? translate('fork.loops.status.close.cancel', 'Cancel')
              : translate('fork.loops.adaptive.restore.close', 'Close')}
          </Button>
          {(outcome !== null && !isRestored) || status === 'failed' ? (
            <Button type="button" size="sm" onClick={previewAgain}>
              {translate('fork.loops.adaptive.restore.again', 'Preview again')}
            </Button>
          ) : null}
          {canApply && preview && preview.files.length > 0 ? (
            <Button
              type="button"
              variant={
                selected.some(({ change }) => change === 'remove') ? 'destructive' : 'default'
              }
              size="sm"
              disabled={sending || selected.length === 0}
              onClick={() => void apply()}
            >
              {race ? applyLabel(selected.length) : restoreLabel(selected.length)}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
