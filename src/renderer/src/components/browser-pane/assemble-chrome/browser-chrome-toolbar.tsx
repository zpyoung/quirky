import { useRef } from 'react'
import {
  BrowserNavigationControlRow,
  type BrowserNavigationControls
} from './browser-navigation-control-row'
import {
  BROWSER_CHROME_FOLD_ORDER,
  useBrowserChromeToolFold,
  type BrowserChromeFoldStage
} from './use-browser-chrome-tool-fold'
import {
  BrowserAnnotateSplitButton,
  type BrowserChromeElementTools,
  type BrowserChromeMarkupTool,
  type BrowserChromeNoteActions
} from './browser-annotate-split-button'
import { MarkupDrawButton } from '../annotate/MarkupDrawButton'

export type {
  BrowserChromeElementTools,
  BrowserChromeMarkupTool,
  BrowserChromeNoteActions
} from './browser-annotate-split-button'

export type BrowserChromeToolAction = {
  onSelect: () => void
  label: string
  disabled?: boolean
}

export type BrowserChromeOverflowMenuProps = {
  triggerRef: React.RefObject<HTMLButtonElement | null>
  /** Run after menu close without focus return; focusing the ⋯ trigger would immediately dismiss a new popover or dialog. */
  deferUntilClose: (action: () => void) => void
  onMenuCloseAutoFocus: (event: Event) => void
}

/**
 * One row for browsing and document previews: navigation, the address, one agent tool and ⋯.
 * Page actions live in the address slot; browser actions live in each surface's ⋯ menu.
 */
export function BrowserChromeToolbar({
  controls,
  addressSlot,
  reloadControl,
  reloadLabel,
  elementTools,
  markup,
  notes,
  overflowMenu,
  showTourAnchors = false,
  pinAnnotateLabel = false
}: {
  controls: BrowserNavigationControls
  addressSlot: React.ReactNode
  reloadControl?: React.ReactNode
  reloadLabel?: string
  elementTools: BrowserChromeElementTools | null
  markup: BrowserChromeMarkupTool
  notes?: BrowserChromeNoteActions | null
  overflowMenu: (props: BrowserChromeOverflowMenuProps) => React.ReactNode
  /** Only the browsing pane anchors the contextual tour; a second anchor would steal its steps. */
  showTourAnchors?: boolean
  /** Keeps the tour's target fully labelled while it is pointed at. */
  pinAnnotateLabel?: boolean
}): React.JSX.Element {
  const rowRef = useRef<HTMLDivElement>(null)
  const overflowTriggerRef = useRef<HTMLButtonElement>(null)
  const present: Record<BrowserChromeFoldStage, boolean> = {
    extensions: false,
    'annotate-label': !pinAnnotateLabel
  }
  const folded = useBrowserChromeToolFold(
    rowRef,
    BROWSER_CHROME_FOLD_ORDER.filter((stage) => present[stage])
  )

  const afterMenuCloseRef = useRef<(() => void) | null>(null)
  const deferUntilClose = (action: () => void): void => {
    afterMenuCloseRef.current = action
  }
  const onMenuCloseAutoFocus = (event: Event): void => {
    const action = afterMenuCloseRef.current
    if (!action) {
      return
    }
    afterMenuCloseRef.current = null
    event.preventDefault()
    action()
  }

  return (
    <BrowserNavigationControlRow
      rowRef={rowRef}
      controls={controls}
      addressSlot={addressSlot}
      reloadControl={reloadControl}
      reloadLabel={reloadLabel}
      showTourAnchors={showTourAnchors}
    >
      {elementTools ? (
        <BrowserAnnotateSplitButton
          tools={elementTools}
          markup={markup}
          notes={notes}
          compact={folded.has('annotate-label')}
          showTourAnchors={showTourAnchors}
        />
      ) : (
        <MarkupDrawButton
          onClick={markup.onToggle}
          disabled={markup.disabled}
          active={markup.active}
          surfaceActive={markup.canShowDiscoveryHint}
          className="h-7 w-7"
        />
      )}
      <span className="flex shrink-0 items-center">
        {overflowMenu({
          triggerRef: overflowTriggerRef,
          deferUntilClose,
          onMenuCloseAutoFocus
        })}
      </span>
    </BrowserNavigationControlRow>
  )
}
