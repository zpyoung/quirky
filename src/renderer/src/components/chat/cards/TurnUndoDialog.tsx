import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import type { TurnChangesFile } from '../../../../../shared/agent-session-journal-v1-items'
import type { TurnUndoPreviewFile } from '../../../../../shared/turn-undo'
import type { ShownTurnUndo, TurnUndoStop } from '../../../../../shared/turn-undo-flow'
import { Delta } from './Card'
import {
  undoDiffersWords,
  undoReasonWords,
  undoStopTitle,
  undoStopWords,
  undoTitleWords,
  undoWords,
  undoWriterWords
} from './turn-undo-wording'
import type { TurnUndoControls } from './use-turn-undo'

function detailWords(file: TurnUndoPreviewFile): string | null {
  if (file.outcome === 'left-alone') {
    return `${translate('components.chat.turnUndo.leftAlone', 'Will be left alone.')} ${undoReasonWords(file.reason)}`
  }
  if (file.created) {
    return translate(
      'components.chat.turnUndo.willRemove',
      'Pi created this file. It will be removed.'
    )
  }
  return file.keepsLaterEdits
    ? translate('components.chat.turnUndo.keepsLater', 'Later changes to it will be kept.')
    : null
}

function PreviewFiles({
  preview,
  files
}: {
  preview: ShownTurnUndo
  files: readonly TurnChangesFile[]
}): React.JSX.Element {
  return (
    <ul className="flex max-h-60 flex-col gap-2 overflow-y-auto scrollbar-sleek">
      {preview.files.map((shown) => {
        const counts = files.find(({ path }) => path === shown.path)
        const detail = detailWords(shown)
        return (
          <li key={shown.path} className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="min-w-0 flex-1 truncate font-mono text-chat-code text-foreground"
                title={shown.path}
              >
                {shown.path}
              </span>
              {shown.outcome === 'undo' && counts && (
                <Delta
                  {...(counts.added !== undefined ? { added: counts.added } : {})}
                  {...(counts.removed !== undefined ? { removed: counts.removed } : {})}
                />
              )}
            </div>
            {detail && <p className="text-xs">{detail}</p>}
          </li>
        )
      })}
    </ul>
  )
}

function StopWords({ stop }: { stop: TurnUndoStop }): React.JSX.Element {
  const differs = 'differs' in stop ? stop.differs : undefined
  return (
    <>
      <p>{undoStopWords(stop)}</p>
      {differs && differs.length > 0 && <p>{undoDiffersWords(differs)}</p>}
    </>
  )
}

/**
 * Shows what the host says an undo would do to each file and asks once, then says why when it did
 * not happen. Closing it at any point but while files are written changes nothing.
 */
export function TurnUndoDialog({
  flow,
  files
}: {
  flow: TurnUndoControls
  files: readonly TurnChangesFile[]
}): React.JSX.Element | null {
  const { step, isSlow, returnFocus, confirm, again, close } = flow
  const mainButton = useRef<HTMLButtonElement>(null)
  if (step.at === 'idle' || step.at === 'checking') {
    return null
  }
  const isUndoing = step.at === 'undoing'
  const preview = step.at === 'stopped' ? null : step.preview
  const undoing = preview?.files.filter(({ outcome }) => outcome === 'undo').length ?? 0
  const canConfirm = preview !== null && preview.previewId !== null
  const canAskAgain = step.at === 'stopped' && step.stop.reason !== 'gone'
  return (
    <Dialog open onOpenChange={(next) => !next && !isUndoing && close()}>
      <DialogContent
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          mainButton.current?.focus()
        }}
        // The dialog has no trigger element to hand the focus back to.
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {step.at === 'stopped'
              ? undoStopTitle(step.stop)
              : undoTitleWords(undoing, step.preview.files.length)}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-3 [overflow-wrap:anywhere]">
              {step.at === 'stopped' ? (
                <StopWords stop={step.stop} />
              ) : (
                <>
                  <PreviewFiles preview={step.preview} files={files} />
                  {canConfirm && step.preview.otherWriters.length > 0 && (
                    <p>{undoWriterWords(step.preview.otherWriters.map(({ name }) => name))}</p>
                  )}
                  {canConfirm && (
                    <p>
                      {translate(
                        'components.chat.turnUndo.filesOnly',
                        'This only changes files. The chat stays as it is.'
                      )}
                    </p>
                  )}
                </>
              )}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {isUndoing && isSlow && (
            <LoadingSpinner className="mr-auto size-4 self-center text-muted-foreground" />
          )}
          <Button
            ref={canConfirm || canAskAgain ? undefined : mainButton}
            type="button"
            variant="ghost"
            disabled={isUndoing}
            onClick={close}
          >
            {canConfirm
              ? translate('components.chat.turnUndo.cancel', 'Cancel')
              : translate('components.chat.turnUndo.close', 'Close')}
          </Button>
          {canConfirm && (
            <Button
              ref={mainButton}
              type="button"
              disabled={isUndoing}
              aria-busy={isUndoing}
              onClick={confirm}
            >
              {undoWords()}
            </Button>
          )}
          {canAskAgain && (
            <Button ref={mainButton} type="button" onClick={again}>
              {translate('components.chat.turnUndo.checkAgain', 'Check again')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
