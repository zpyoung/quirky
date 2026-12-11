import { useEffect, useMemo, useState } from 'react'
import { useSortable } from '@dnd-kit/sortable'
import {
  X,
  ExternalLink,
  Copy,
  CopyX,
  Pin,
  PinOff,
  PanelLeftClose,
  PanelRightClose,
  Volume2,
  VolumeX,
  Square
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { TabHoverCard } from './TabHoverCard'
import { QUIRKY_BROWSER_BLANK_URL } from '../../../../shared/constants'
import { redactKagiSessionToken } from '../../../../shared/browser-url'
import type { BrowserTab as BrowserTabState } from '../../../../shared/browser-workspace-types'
import { CLOSE_ALL_CONTEXT_MENUS_EVENT } from '@/lib/close-all-context-menus'
import { keepFocusPressProps } from '@/lib/focus-keeping-press'
import { getLiveBrowserUrl } from '../browser-pane/describe-page/live-browser-url-registry'
import type { TabDragItemData } from '../tab-group/useTabDragSplit'
import {
  getDropIndicatorClasses,
  getTabRootStateClasses,
  type DropIndicator
} from './drop-indicator'
import { preventMiddleButtonDefault } from './middle-button-default-guard'
import { translate } from '@/i18n/i18n'
import { openPageInSystemBrowser } from '../browser-pane/describe-page/open-page-in-system-browser'
import { TAB_LABEL_WIDTH_CLASSES } from './tab-width-rules'
import { useTabStripSlotProps } from './use-tab-strip-slot-props'
import { TabWorkspaceLayoutMenuSection } from './TabWorkspaceLayoutMenuSection'
import { useTabStripPointerActivation } from './tab-strip-pointer-activation'
import { TAB_CONTEXT_MENU_CONTENT_CLASS } from './tab-context-menu-sizing'
import { preventSecondaryTabMenuSelection } from './prevent-secondary-tab-menu-selection'
import { cn } from '@/lib/utils'
import { BrowserFavicon } from '@/components/browser-favicon'
import { AgentCursorGlyph } from '../browser-pane/agent-cursor/agent-cursor-glyph'
import {
  useBrowserAgentController,
  useBrowserAgentDrivesAnyPage
} from '../browser-pane/agent-cursor/browser-agent-activity-state'
import {
  remoteHostBrowserControlLabel,
  remoteHostBrowserControlStopLabel,
  setRemoteHostBrowserControlStopped
} from '../browser-pane/remote-host-browser-control'
import { useBrowserPagesHaveHeldPrompt } from '../browser-pane/browser-page-prompt-held-state'
import { CopyTabIdMenuItem } from './CopyTabIdMenuItem'
import { CloseSplitPaneMenuItem } from './CloseSplitPaneMenuItem'
import { useAppStore } from '@/store'

export function formatBrowserTabUrlLabel(url: string): string {
  if (url === QUIRKY_BROWSER_BLANK_URL || url === 'about:blank') {
    return 'New Tab'
  }
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return url
  }
}

export function getBrowserTabLabel(tab: BrowserTabState): string {
  if (
    !tab.title ||
    tab.title === tab.url ||
    tab.title === QUIRKY_BROWSER_BLANK_URL ||
    tab.title === 'about:blank'
  ) {
    return formatBrowserTabUrlLabel(tab.url)
  }
  return tab.title || tab.url
}

function isBlankBrowserTab(tab: BrowserTabState): boolean {
  return tab.url === QUIRKY_BROWSER_BLANK_URL || tab.url === 'about:blank'
}

export default function BrowserTab({
  tab,
  isActive,
  isPinned,
  hasTabsToRight,
  hasTabsToLeft,
  tabCount,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseToRight,
  onCloseToLeft,
  onCloseSplitPane,
  onDuplicate,
  onTogglePin,
  dragData,
  dropIndicator
}: {
  tab: BrowserTabState
  isActive: boolean
  isPinned: boolean
  hasTabsToRight: boolean
  hasTabsToLeft: boolean
  tabCount: number
  onActivate: () => void
  onClose: () => void
  onCloseOthers: () => void
  onCloseToRight: () => void
  onCloseToLeft: () => void
  onCloseSplitPane?: () => void
  onDuplicate?: () => void
  onTogglePin: () => void
  dragData: TabDragItemData
  dropIndicator?: DropIndicator
}): React.JSX.Element {
  // Why: no transform/transition/isDragging styling — the drag design is
  // that tabs stay visually anchored; only the blue insertion bar moves.
  const { attributes, listeners, setNodeRef } = useSortable({
    id: tab.id,
    data: dragData
  })
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPoint, setMenuPoint] = useState({ x: 0, y: 0 })

  // Why: about:blank and other non-http URLs should not be sent to the
  // system browser. Disable the context menu item instead of silently
  // calling shell.openUrl with an unsupported URL.
  const openInBrowserUrl = redactKagiSessionToken(
    getLiveBrowserUrl(tab.activePageId ?? tab.id) ?? tab.url
  )
  let isHttpUrl = false
  try {
    const parsed = new URL(openInBrowserUrl)
    isHttpUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    // invalid URL — leave disabled
  }
  const tabLabel = getBrowserTabLabel(tab)
  const audible = useAppStore((s) =>
    (s.browserPagesByWorkspace[tab.id] ?? []).some((page) => s.browserAudiblePageIds[page.id])
  )
  const audioMuted = useAppStore((s) => Boolean(s.browserAudioMutedTabIds[tab.id]))
  // Why: a muted tab keeps its icon after sound stops, so it can be unmuted from the strip.
  const showAudioControl = audible || audioMuted
  const setBrowserTabAudioMuted = useAppStore((s) => s.setBrowserTabAudioMuted)
  const toggleAudioMutedLabel = audioMuted
    ? translate('components.tab.bar.BrowserTab.unmuteTab', 'Unmute Tab')
    : translate('components.tab.bar.BrowserTab.muteTab', 'Mute Tab')
  const tabPageIds = useMemo(
    () => (tab.pageIds?.length ? tab.pageIds : [tab.activePageId ?? tab.id]),
    [tab.pageIds, tab.activePageId, tab.id]
  )
  const agentDriving = useBrowserAgentDrivesAnyPage(tabPageIds)
  const pendingPromptLabel = useBrowserPagesHaveHeldPrompt(tabPageIds)
    ? translate('browserTab.pendingPrompt', 'Page is waiting for a response')
    : null
  const controller = useBrowserAgentController(tabPageIds)
  const agentDrivingLabel = controller
    ? remoteHostBrowserControlLabel(controller.hostLabel)
    : translate('browserTab.agentDriving', 'An agent is using this page')

  useEffect(() => {
    const closeMenu = (): void => setMenuOpen(false)
    window.addEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
    return () => window.removeEventListener(CLOSE_ALL_CONTEXT_MENUS_EVENT, closeMenu)
  }, [])

  // Why: Electron <webview> elements run in a separate process, so clicking
  // inside one never dispatches a pointerdown on the renderer document. Radix
  // DropdownMenu relies on document pointerdown for outside-click detection,
  // so it misses webview clicks. Listening for window blur catches the moment
  // focus leaves the renderer (including into a webview).
  useEffect(() => {
    if (!menuOpen) {
      return
    }
    const dismiss = (): void => setMenuOpen(false)
    window.addEventListener('blur', dismiss)
    return () => window.removeEventListener('blur', dismiss)
  }, [menuOpen])

  // Why: defer activation to pointer-up so dragging the tab (reorder / move into
  // another pane / split) does not switch the active tab mid-gesture.
  const { onPointerDown: onTabPointerDown } = useTabStripPointerActivation({ onActivate })
  const slotProps = useTabStripSlotProps(tab.id, isActive)

  const tabRoot = (
    <div
      ref={setNodeRef}
      data-tab-id={tab.id}
      data-active={isActive ? 'true' : 'false'}
      data-pinned={isPinned ? 'true' : 'false'}
      {...attributes}
      {...listeners}
      className={`${getTabRootStateClasses(isActive)} ${getDropIndicatorClasses(dropIndicator ?? null)}`}
      onPointerDown={(e) => {
        onTabPointerDown(
          e,
          listeners?.onPointerDown as ((event: React.PointerEvent<Element>) => void) | undefined
        )
      }}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault()
        }
      }}
      onMouseUp={preventMiddleButtonDefault}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          e.stopPropagation()
          if (isPinned) {
            return
          }
          onClose()
        }
      }}
    >
      {/* Keep browser identity distinct on inactive tabs too; muted icons look disabled. */}
      {agentDriving ? (
        // Why: the dimmed favicon keeps the site recognizable under the agent's arrow.
        <span role="img" aria-label={agentDrivingLabel} className="relative mr-1 size-3 shrink-0">
          <BrowserFavicon
            faviconUrl={tab.faviconUrl}
            className="size-3 opacity-30"
            fallbackClassName="text-blue-500"
          />
          <AgentCursorGlyph className="pointer-events-none absolute inset-0 size-3" />
        </span>
      ) : (
        <BrowserFavicon
          faviconUrl={tab.faviconUrl}
          loading={tab.loading && !tab.loadError && !isBlankBrowserTab(tab)}
          className="size-3 mr-1"
          fallbackClassName="text-blue-500"
        />
      )}
      {isPinned && <Pin className="mr-1 size-3 shrink-0 text-muted-foreground" aria-hidden />}
      <span className={`${TAB_LABEL_WIDTH_CLASSES} mr-1`}>{tabLabel}</span>
      {pendingPromptLabel && (
        <span
          data-browser-tab-prompt-badge=""
          role="img"
          aria-label={pendingPromptLabel}
          className="mr-1 size-1.5 shrink-0 rounded-full bg-status-warning"
        />
      )}
      {showAudioControl && (
        // Why: unlike close, stays visible on inactive tabs; finding the playing tab is the point.
        <button
          type="button"
          aria-label={toggleAudioMutedLabel}
          className="flex items-center justify-center w-4 h-4 rounded-sm shrink-0 text-muted-foreground hover:text-foreground hover:bg-muted"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            setBrowserTabAudioMuted(tab.id, !audioMuted)
          }}
        >
          {audioMuted ? <VolumeX className="size-3" /> : <Volume2 className="size-3" />}
        </button>
      )}
      {!isPinned && (
        <button
          className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-1 focus-visible:ring-ring"
          data-tab-close-button="true"
          type="button"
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
      )}
    </div>
  )

  return (
    <>
      <div
        {...slotProps}
        onContextMenuCapture={(event) => {
          if (event.target instanceof Node && event.currentTarget.contains(event.target)) {
            event.preventDefault()
            window.dispatchEvent(new Event(CLOSE_ALL_CONTEXT_MENUS_EVENT))
            setMenuPoint({ x: event.clientX, y: event.clientY })
            setMenuOpen(true)
          }
        }}
      >
        {menuOpen ? (
          tabRoot
        ) : (
          <TabHoverCard
            title={tabLabel}
            icon={<BrowserFavicon faviconUrl={tab.faviconUrl} className="size-4" />}
            programName={
              pendingPromptLabel ??
              (agentDriving
                ? agentDrivingLabel
                : isBlankBrowserTab(tab)
                  ? translate('tabHoverCard.browser', 'Browser')
                  : formatBrowserTabUrlLabel(redactKagiSessionToken(tab.url)))
            }
          >
            {tabRoot}
          </TabHoverCard>
        )}
      </div>

      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            aria-hidden
            tabIndex={-1}
            className="pointer-events-none fixed size-px opacity-0"
            style={{ left: menuPoint.x, top: menuPoint.y }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          className={cn(
            'rounded-[11px] border-border/80 p-1 shadow-[0_16px_36px_rgba(0,0,0,0.24)]',
            TAB_CONTEXT_MENU_CONTENT_CLASS
          )}
          sideOffset={0}
          align="start"
          onPointerUpCapture={preventSecondaryTabMenuSelection}
        >
          {controller && window.api?.browser?.setRemoteHostStopped ? (
            <>
              <DropdownMenuItem
                onSelect={() => void setRemoteHostBrowserControlStopped(controller, true)}
              >
                <Square className="size-3.5" />
                {remoteHostBrowserControlStopLabel()}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <TabWorkspaceLayoutMenuSection
            unifiedTabId={dragData.unifiedTabId}
            groupId={dragData.groupId}
            trailingSeparator
          />
          {onDuplicate ? (
            <>
              <DropdownMenuItem onSelect={onDuplicate}>
                <Copy className="size-3.5" />
                {translate('auto.components.tab.bar.BrowserTab.5d6e89891f', 'Duplicate Tab')}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          ) : null}
          <DropdownMenuItem onSelect={onTogglePin}>
            {isPinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
            {isPinned
              ? translate('auto.components.tab.bar.BrowserTab.c5aaee8c39', 'Unpin Tab')
              : translate('auto.components.tab.bar.BrowserTab.911542656f', 'Pin Tab')}
          </DropdownMenuItem>
          {showAudioControl ? (
            <DropdownMenuItem onSelect={() => setBrowserTabAudioMuted(tab.id, !audioMuted)}>
              {audioMuted ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
              {toggleAudioMutedLabel}
            </DropdownMenuItem>
          ) : null}
          <CopyTabIdMenuItem
            unifiedTabId={dragData.unifiedTabId}
            target={() => {
              const state = useAppStore.getState()
              const pages = state.browserPagesByWorkspace[tab.id]
              const page = pages?.find(({ id }) => id === tab.activePageId) ?? pages?.[0]
              const pageId = page?.id ?? tab.activePageId ?? tab.pageIds?.[0]
              return {
                kind: 'browser',
                browserPageId: pageId
                  ? (state.remoteBrowserPageHandlesByPageId[pageId]?.remotePageId ??
                    page?.remoteBrowserPageId ??
                    pageId)
                  : null
              }
            }}
          />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => !isPinned && onClose()} disabled={isPinned}>
            <X className="size-3.5" />
            {translate('auto.components.tab.bar.BrowserTab.1611a1324b', 'Close')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onCloseOthers} disabled={tabCount <= 1}>
            <CopyX className="size-3.5" />
            {translate('components.tab.bar.BrowserTab.closeOthers', 'Close Others')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onCloseToRight} disabled={!hasTabsToRight}>
            <PanelRightClose className="size-3.5" />
            {translate(
              'auto.components.tab.bar.BrowserTab.9dd880bd56',
              'Close All Tabs To The Right'
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onCloseToLeft} disabled={!hasTabsToLeft}>
            <PanelLeftClose className="size-3.5" />
            {translate(
              'components.tab.bar.BrowserTab.closeTabsToLeft',
              'Close All Tabs To The Left'
            )}
          </DropdownMenuItem>
          <CloseSplitPaneMenuItem onCloseSplitPane={onCloseSplitPane} />
          <DropdownMenuItem
            onSelect={() => {
              const pages = useAppStore.getState().browserPagesByWorkspace[tab.id]
              const page = pages?.find(({ id }) => id === tab.activePageId) ?? pages?.[0]
              openPageInSystemBrowser(openInBrowserUrl, {
                worktreeId: tab.worktreeId,
                runtimeEnvironmentId: page?.browserRuntimeEnvironmentId
              })
            }}
            disabled={!isHttpUrl}
          >
            <ExternalLink className="size-3.5" />
            {translate('auto.components.tab.bar.BrowserTab.6e0bc8f3a8', 'Open In Browser')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
