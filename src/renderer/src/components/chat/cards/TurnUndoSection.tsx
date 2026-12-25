import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { TurnUndoRow } from '../../../../../shared/turn-undo-card'
import { useChatTurnEnv } from '../turn/chat-turn-env'
import type { CitedPassages } from './cited-patch-lines'
import { TurnChangesCardNote } from './TurnChangesCardNote'
import { TurnChangesFileRow } from './TurnChangesFileRow'
import { undoneWords, undoReasonWords, undoStopWords, undoWords } from './turn-undo-wording'
import type { TurnUndoControls } from './use-turn-undo'

/** Asks what undoing would do; for one file when it has a path, else for all of the turn. */
export function TurnUndoButton({
  flow,
  path,
  label = undoWords()
}: {
  flow: TurnUndoControls
  path?: string
  label?: string
}): React.JSX.Element {
  const { isWorking = false } = useChatTurnEnv()
  const isChecking = flow.step.at === 'checking'
  return (
    <Button
      type="button"
      variant={path === undefined ? 'outline' : 'ghost'}
      size="xs"
      className="shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      disabled={isWorking}
      // Not disabled while checking: that drops the focus the dialog gives back.
      aria-disabled={isChecking}
      aria-busy={isChecking}
      {...(path === undefined
        ? {}
        : {
            'aria-label': translate('components.chat.turnUndo.undoFile', 'Undo in {{file}}', {
              file: path
            })
          })}
      onClick={({ currentTarget }) =>
        flow.start(path === undefined ? undefined : [path], currentTarget)
      }
    >
      {label}
    </Button>
  )
}

/** What Pi's own edits did in the turn, each file with its Undo until it is undone. */
export function TurnUndoSection({
  rows,
  flow,
  rowProps,
  expandable,
  cited,
  offersAll,
  reverted
}: {
  rows: readonly TurnUndoRow[]
  flow: TurnUndoControls
  rowProps: Pick<
    React.ComponentProps<typeof TurnChangesFileRow>,
    'turnId' | 'commentKey' | 'onPatchRead'
  >
  expandable: boolean
  /** Lines of one file to open its diff at. */
  cited: CitedPassages | null
  offersAll: boolean
  /** Files whose every change was already reverted from the turn's tab. */
  reverted: ReadonlySet<string>
}): React.JSX.Element {
  const title = translate('components.chat.turnUndo.byPi', 'Edited by Pi')
  return (
    <section aria-label={title}>
      <div className="flex min-h-8 items-center gap-2 border-t border-border px-3 pt-1">
        <h4 className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
          {title}
        </h4>
        {offersAll && (
          <TurnUndoButton
            flow={flow}
            label={translate('components.chat.turnUndo.undoAll', 'Undo all')}
          />
        )}
      </div>
      <ul className="flex flex-col px-2 pb-1 [overflow-wrap:anywhere]">
        {rows.map(({ file, isListed, state, reason }) => (
          <TurnChangesFileRow
            key={file.path}
            {...rowProps}
            file={file}
            expandable={expandable && isListed}
            undone={state === 'undone'}
            cited={cited?.path === file.path ? cited : null}
            reverted={reverted.has(file.path)}
            {...(state === 'left-alone'
              ? {
                  detail: `${translate('components.chat.turnUndo.notUndone', 'Not undone.')} ${undoReasonWords(reason)}`
                }
              : {})}
            action={
              state === 'undone' || reverted.has(file.path) ? undefined : (
                <TurnUndoButton flow={flow} path={file.path} />
              )
            }
          />
        ))}
      </ul>
    </section>
  )
}

/** How much of Pi's part of the turn is undone, and what the rest of it waits for. */
export function TurnUndoNote({
  rows,
  isOpen
}: {
  rows: readonly TurnUndoRow[]
  /** Some of it can still be undone. */
  isOpen: boolean
}): React.JSX.Element {
  const { isWorking = false } = useChatTurnEnv()
  const undone = rows.filter(({ state }) => state === 'undone').length
  return (
    <>
      {undone > 0 && <TurnChangesCardNote>{undoneWords(undone, rows.length)}</TurnChangesCardNote>}
      {isOpen && isWorking && (
        <TurnChangesCardNote>{undoStopWords({ ok: false, reason: 'busy' })}</TurnChangesCardNote>
      )}
    </>
  )
}
