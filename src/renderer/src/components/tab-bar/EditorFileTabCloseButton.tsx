import { X } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { keepFocusPressProps } from '@/lib/focus-keeping-press'

function EditorFileTabCloseButton({
  isDirty,
  onClose
}: {
  isDirty: boolean
  onClose: () => void
}): React.JSX.Element {
  return (
    <button
      className="flex size-4 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-1 focus-visible:ring-ring"
      type="button"
      // Why: simulator unified tabs reuse this tab chrome, so E2E needs
      // the same stable close affordance on the real button users click.
      data-tab-close-button="true"
      data-tab-dirty={isDirty || undefined}
      aria-label={translate(
        'auto.components.tab.bar.EditorFileTabCloseButton.4655cf570e',
        'Close tab'
      )}
      {...keepFocusPressProps}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onClose()
      }}
    >
      <X className="w-3 h-3" />
    </button>
  )
}

/** The dirty dot and close button share one slot so autosave cannot change tab width. */
export function EditorFileTabStatusSlot({
  isDirty,
  isPinned,
  onClose
}: {
  isDirty: boolean
  isPinned: boolean
  onClose: () => void
}): React.JSX.Element {
  return (
    <div className="relative flex items-center justify-center size-4 shrink-0">
      {isDirty && (
        // Gives way to the close button on hover/focus; pinned tabs have none, so their dot stays.
        <span
          className={`absolute size-1.5 rounded-full bg-foreground/60${
            isPinned ? '' : ' group-hover:hidden group-focus-within:hidden'
          }`}
        />
      )}
      {!isPinned && <EditorFileTabCloseButton isDirty={isDirty} onClose={onClose} />}
    </div>
  )
}
