import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import type { LoopActionAvailability } from '../../../../shared/fork-loops/loop-action-availability'
import type {
  PendingLoopDecision,
  SettledLoopDecision
} from '../../../../shared/fork-loops/loop-owner-decision'
import { SECTION_HEADING } from '../loop-rail-parts'
import { nextStepText, unavailableActionText } from './adaptive-status-labels'

type FileChange = PendingLoopDecision['preview']['files'][number]['change']

function fileCounts({ files, moreFiles }: PendingLoopDecision['preview']): string[] {
  const count = (change: FileChange): number =>
    files.filter((file) => file.change === change).length
  const restored = count('restore')
  const removed = count('remove')
  return [
    ...(restored === 0
      ? []
      : [
          restored === 1
            ? translate('fork.loops.adaptive.decision.restores_one', 'Will restore 1 file')
            : translate(
                'fork.loops.adaptive.decision.restores_other',
                'Will restore {{count}} files',
                { count: restored }
              )
        ]),
    ...(removed === 0
      ? []
      : [
          removed === 1
            ? translate('fork.loops.adaptive.decision.removes_one', 'Will remove 1 file')
            : translate(
                'fork.loops.adaptive.decision.removes_other',
                'Will remove {{count}} files',
                { count: removed }
              )
        ]),
    ...(moreFiles === 0
      ? []
      : [
          moreFiles === 1
            ? translate('fork.loops.adaptive.decision.moreFiles_one', '1 more not listed')
            : translate(
                'fork.loops.adaptive.decision.moreFiles_other',
                '{{count}} more not listed',
                {
                  count: moreFiles
                }
              )
        ])
  ]
}

function changeLabel(change: FileChange): string {
  switch (change) {
    case 'restore':
      return translate('fork.loops.adaptive.decision.file.restore', 'Restore')
    case 'remove':
      return translate('fork.loops.adaptive.decision.file.remove', 'Remove')
    case 'keep':
      return translate('fork.loops.adaptive.decision.file.keep', 'Keep')
  }
}

function FilePreview({ preview }: { preview: PendingLoopDecision['preview'] }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const listId = useId()
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs">{fileCounts(preview).join(' · ')}</p>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(!open)}
        >
          {open
            ? translate('fork.loops.adaptive.decision.hideFiles', 'Hide files')
            : translate('fork.loops.adaptive.decision.showFiles', 'Show files')}
        </Button>
      </div>
      <ul
        id={listId}
        hidden={!open}
        className="scrollbar-sleek max-h-40 space-y-0.5 overflow-y-auto rounded-md bg-muted p-2 text-xs"
      >
        {preview.files.map(({ path, change }) => (
          <li key={path} className="flex gap-2">
            <span className="w-14 shrink-0 text-muted-foreground">{changeLabel(change)}</span>
            <span className="min-w-0 font-mono break-all">{path}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A change the host proposes. Only the person here can approve it, and nothing is preselected. */
export function LoopDecisionCard({
  decision,
  approve,
  decline,
  sending,
  onAnswer
}: {
  decision: PendingLoopDecision
  approve: LoopActionAvailability
  decline: LoopActionAvailability
  sending: boolean
  onAnswer: (answer: 'approve' | 'decline') => void
}): React.JSX.Element {
  const { kind, title, reason, preview } = decision
  const reasonId = useId()
  const heading = translate('fork.loops.adaptive.status.decision', 'Decision needed')
  const blocked = decline.available ? (approve.available ? null : approve.reason) : decline.reason
  // the host notice already says why nothing can be sent
  const explained = blocked === 'host-lost' ? null : blocked
  const removesFiles = preview.files.some(({ change }) => change === 'remove')
  return (
    <SecuritySurface>
      <section
        aria-label={heading}
        className="space-y-2 rounded-md border border-status-warning-border bg-card p-3 text-card-foreground"
      >
        <h3 className={SECTION_HEADING}>{heading}</h3>
        <p role="status" className="text-sm font-medium break-words">
          {title}
        </p>
        <p className="text-xs break-words text-muted-foreground">{reason}</p>
        {preview.files.length > 0 ? <FilePreview preview={preview} /> : null}
        {preview.keeps.length > 0 ? (
          <p className="text-xs break-words">
            {translate('fork.loops.adaptive.decision.keeps', 'Keeps: {{items}}', {
              items: preview.keeps.join(', ')
            })}
          </p>
        ) : null}
        {preview.cannotUndo.length > 0 ? (
          <p className="text-xs break-words text-status-warning-foreground">
            {translate('fork.loops.adaptive.decision.cannotUndo', "Can't undo: {{items}}", {
              items: preview.cannotUndo.join(', ')
            })}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={sending || !decline.available}
            onClick={() => onAnswer('decline')}
          >
            {kind === 'restore'
              ? translate('fork.loops.adaptive.decision.keepWork', 'Keep current work')
              : translate('fork.loops.adaptive.decision.keepSession', 'Keep this session')}
          </Button>
          <Button
            type="button"
            variant={removesFiles ? 'destructive' : 'default'}
            size="sm"
            disabled={sending || !approve.available}
            aria-describedby={explained ? reasonId : undefined}
            onClick={() => onAnswer('approve')}
          >
            {kind === 'restore'
              ? translate('fork.loops.adaptive.decision.restore', 'Restore files')
              : translate('fork.loops.adaptive.decision.startFresh', 'Start fresh')}
          </Button>
        </div>
        {explained ? (
          <p id={reasonId} className="text-xs text-muted-foreground">
            {unavailableActionText(explained)}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {kind === 'restore'
            ? translate(
                'fork.loops.adaptive.decision.afterKeepWork',
                'If you keep the current work, the loop stays paused until you resume it.'
              )
            : translate(
                'fork.loops.adaptive.decision.afterKeepSession',
                'If you keep this session, the loop stays paused until you resume it.'
              )}
        </p>
      </section>
    </SecuritySurface>
  )
}

function settledText({ kind, state }: SettledLoopDecision): string {
  switch (state) {
    case 'declined':
      return kind === 'restore'
        ? translate(
            'fork.loops.adaptive.decision.keptWork',
            'Kept the current work. Resume when you are ready.'
          )
        : translate(
            'fork.loops.adaptive.decision.keptSession',
            'Kept this session. Resume when you are ready.'
          )
    case 'approved':
      return translate(
        'fork.loops.adaptive.unavailable.decisionRunning',
        'An approved change is being applied.'
      )
    case 'applied':
      return kind === 'restore'
        ? translate('fork.loops.adaptive.decision.restored', 'Restored the files.')
        : translate(
            'fork.loops.adaptive.decision.freshOnResume',
            'Approved. The fresh session starts when you resume.'
          )
    case 'failed':
      return translate(
        'fork.loops.adaptive.decision.failed',
        'The approved change did not go through. Check the files before you resume.'
      )
    case 'superseded':
      return kind === 'restore'
        ? translate(
            'fork.loops.adaptive.decision.superseded',
            'The loop changed, so its pending decision was withdrawn.'
          )
        : translate(
            'fork.loops.adaptive.decision.resetSuperseded',
            'The loop changed, so its question about a fresh session no longer applies.'
          )
    case 'unknown':
      return nextStepText('check-files')
  }
}

/** What came of the last decision, until the loop goes on. */
export function LoopDecisionResult({
  decision
}: {
  decision: SettledLoopDecision
}): React.JSX.Element {
  return (
    <p role="status" className="text-xs text-muted-foreground">
      {settledText(decision)}
    </p>
  )
}
