import { useRef } from 'react'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { resolveBrowserSourceUnifiedTab } from '@/lib/browser-workspace-source-resolution'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace-tab-commands'
import { isFloatingWorkspaceId } from '../../../../../shared/floating-workspace-worktree'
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
  extensionControl,
  elementTools,
  markup,
  notes,
  overflowMenu,
  closeTabOwner,
  showTourAnchors = false,
  pinAnnotateLabel = false
}: {
  controls: BrowserNavigationControls
  addressSlot: React.ReactNode
  reloadControl?: React.ReactNode
  reloadLabel?: string
  extensionControl?: React.ReactNode
  elementTools: BrowserChromeElementTools | null
  markup: BrowserChromeMarkupTool
  notes?: BrowserChromeNoteActions | null
  overflowMenu: (props: BrowserChromeOverflowMenuProps) => React.ReactNode
  closeTabOwner?: { worktreeId: string; browserPageId: string }
  /** Only the browsing pane anchors the contextual tour; a second anchor would steal its steps. */
  showTourAnchors?: boolean
  /** Keeps the tour's target fully labelled while it is pointed at. */
  pinAnnotateLabel?: boolean
}): React.JSX.Element {
  const splitTabId = useAppStore((state) => {
    if (
      !closeTabOwner ||
      !isFloatingWorkspaceId(closeTabOwner.worktreeId) ||
      (state.groupsByWorktree[closeTabOwner.worktreeId]?.length ?? 0) < 2
    ) {
      return null
    }
    const tab = resolveBrowserSourceUnifiedTab(
      state,
      closeTabOwner.browserPageId,
      closeTabOwner.worktreeId
    )
    return tab && !tab.isPinned ? tab.id : null
  })
  const closeLabel = translate('auto.components.tab.bar.SortableTab.95db5f2f7d', 'Close tab')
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
      {extensionControl}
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
      {splitTabId && closeTabOwner ? (
        <>
          <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
          <Button
            size="icon-xs"
            variant="ghost"
            className="text-muted-foreground"
            title={closeLabel}
            aria-label={closeLabel}
            onClick={() =>
              dispatchWorkspaceTabCommand({
                type: 'close',
                target: { kind: 'tab', worktreeId: closeTabOwner.worktreeId, tabId: splitTabId }
              })
            }
          >
            <X className="size-3.5" />
          </Button>
        </>
      ) : null}
    </BrowserNavigationControlRow>
  )
}
