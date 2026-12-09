import { useRef, useState } from 'react'
import { EMPTY_LAYOUT } from './layout-serialization'
import { useAppStore } from '../../store'
import { useLinkRoutingPreferenceDialog } from '@/components/link-routing-preference-dialog'
import { isWindowsUserAgent } from './pane-helpers'
import type { SessionRestoredBannerReason } from './session-restored-banner-pane-state'
import { useTerminalPaneStoreActions } from './use-terminal-pane-store-actions'
import type { TerminalPaneChatController } from './use-terminal-pane-chat-state'

export function useTerminalPaneStoreBindings(controller: TerminalPaneChatController) {
  const { expectedLayoutLeafIds, isVisible, measureWhileHidden, tabId } = controller
  const {
    clearRuntimePaneTitle,
    clearTabPtyId,
    consumeTabIssueCommandSplit,
    consumeTabStartupCommand,
    markTerminalBell,
    openSpacePage,
    refreshWorkspaceSpace,
    setRuntimePaneTitle,
    setTabLayout,
    setTabLocalOnlyScrollback,
    updateSettings,
    updateTabPtyId,
    updateTabTitle
  } = useTerminalPaneStoreActions()
  const expectedLayoutLeafIdsAttr =
    expectedLayoutLeafIds.length > 0 ? expectedLayoutLeafIds.join(' ') : undefined
  const initialLayoutRef = useRef(EMPTY_LAYOUT)
  const failedScrollbackRefs = useRef<ReadonlySet<string> | undefined>(undefined)
  const settings = useAppStore((store) => store.settings)
  const requestLinkRoutingPreference = useLinkRoutingPreferenceDialog()
  const keybindings = useAppStore((store) => store.keybindings)
  const rightClickToPaste = settings?.terminalRightClickToPaste ?? isWindowsUserAgent()
  const forceBracketedMultilineTextPaste = isWindowsUserAgent()
  const [startup] = useState(() => useAppStore.getState().pendingStartupByTabId[tabId])
  const [shouldMeasureHiddenStartupState, setShouldMeasureHiddenStartup] = useState(
    () => startup !== undefined && !isVisible
  )
  const shouldMeasureHiddenStartup =
    shouldMeasureHiddenStartupState || (measureWhileHidden === true && !isVisible)
  const [sessionRestoredBannerPaneIds, setSessionRestoredBannerPaneIds] = useState<
    Map<number, SessionRestoredBannerReason>
  >(() => new Map())

  return {
    setTabLayout,
    setTabLocalOnlyScrollback,
    expectedLayoutLeafIdsAttr,
    initialLayoutRef,
    failedScrollbackRefs,
    updateTabTitle,
    setRuntimePaneTitle,
    clearRuntimePaneTitle,
    updateTabPtyId,
    clearTabPtyId,
    markTerminalBell,
    openSpacePage,
    refreshWorkspaceSpace,
    settings,
    updateSettings,
    requestLinkRoutingPreference,
    keybindings,
    rightClickToPaste,
    forceBracketedMultilineTextPaste,
    startup,
    shouldMeasureHiddenStartup,
    setShouldMeasureHiddenStartup,
    sessionRestoredBannerPaneIds,
    setSessionRestoredBannerPaneIds,
    consumeTabStartupCommand,
    consumeTabIssueCommandSplit
  }
}

export type TerminalPaneStoreController = TerminalPaneChatController &
  ReturnType<typeof useTerminalPaneStoreBindings>
