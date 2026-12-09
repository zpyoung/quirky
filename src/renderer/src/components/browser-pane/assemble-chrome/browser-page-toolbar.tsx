import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useShortcutLabel } from '@/hooks/useShortcutLabel'
import { useAppStore } from '@/store'
import type { BrowserReloadTrigger } from '../navigate/browser-reload-action'
import BrowserAddressBar from './BrowserAddressBar'
import { BrowserChromeToolbar, type BrowserChromeNoteActions } from './browser-chrome-toolbar'
import { BrowserReloadControl } from './browser-reload-control'
import { BrowserToolbarMenu } from './BrowserToolbarMenu'
import { BrowserOpenSourceFileButton, BrowserPageStateChips } from './browser-address-chips'
import { SshEgressIndicator } from './browser-egress-indicator'
import { destroyPersistentWebview } from '../host-guest/webview-registry'
import { getLocalBrowserHtmlFile } from '../describe-page/browser-file-url'
import {
  canOpenBrowserFileInWorkspaceEditor,
  openBrowserFileSource
} from '../navigate/browser-file-editor-open'
import type { GrabModeHook } from '../annotate/useGrabMode'
import type {
  BrowserPageConversionOrigin,
  BrowserViewportPresetId
} from '../../../../../shared/browser-workspace-types'
import {
  advanceAcrossBrowserPageConversion,
  returnAcrossBrowserPageConversion
} from '@/lib/browser-page-conversion-history'
import { convertBrowserPageToWorkspaceDoc } from '@/lib/file-preview'
import type { GrabIntent } from '../describe-page/browser-page-types'

/** Binds the shared browser chrome to a browsing page: an editable address bar and session tools. */
export function BrowserPageToolbar({
  browserPageId,
  workspaceId,
  worktreeId,
  sessionProfileId,
  viewportPresetId,
  isActive,
  canGoBack,
  canGoForward,
  convertedFrom,
  convertedTo,
  loading,
  loadFailed,
  webviewRef,
  reloadMenuOpen,
  setReloadMenuOpen,
  reloadButtonLabel,
  reloadButtonLabelKind,
  reloadShortcut,
  hardReloadShortcut,
  runReloadTrigger,
  addressBarValue,
  setAddressBarValue,
  submitAddressBar,
  navigateToUrl,
  addressBarInputRef,
  dismissAddressBarSuggestionsRef,
  grab,
  grabIntent,
  startGrabIntent,
  isBlankTab,
  markupIsActive,
  markupStart,
  markupCancel,
  grabElementShortcut,
  browserAnnotationsLength,
  notes,
  onOpenFind,
  currentBrowserUrl,
  externalUrl
}: {
  browserPageId: string
  workspaceId: string
  worktreeId: string
  sessionProfileId: string | null
  viewportPresetId: BrowserViewportPresetId | null
  isActive: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Set on a page the address bar converted; Back returns across it once guest history runs out. */
  convertedFrom?: BrowserPageConversionOrigin | null
  /** Set on a page Back returned to; Forward re-crosses it once guest history runs out. */
  convertedTo?: BrowserPageConversionOrigin | null
  loading: boolean
  loadFailed: boolean
  webviewRef: RefObject<Electron.WebviewTag | null>
  reloadMenuOpen: boolean
  setReloadMenuOpen: Dispatch<SetStateAction<boolean>>
  reloadButtonLabel: string
  reloadButtonLabelKind: 'stop' | 'retry' | 'reload'
  reloadShortcut: string
  hardReloadShortcut: string
  runReloadTrigger: (trigger: BrowserReloadTrigger) => void
  addressBarValue: string
  setAddressBarValue: Dispatch<SetStateAction<string>>
  submitAddressBar: () => void
  navigateToUrl: (url: string) => void
  addressBarInputRef: RefObject<HTMLInputElement | null>
  dismissAddressBarSuggestionsRef: RefObject<(() => void) | null>
  grab: GrabModeHook
  grabIntent: GrabIntent
  startGrabIntent: (intent: GrabIntent) => void
  isBlankTab: boolean
  markupIsActive: boolean
  markupStart: () => Promise<void>
  markupCancel: () => void
  grabElementShortcut: string
  browserAnnotationsLength: number
  notes: BrowserChromeNoteActions
  onOpenFind: () => void
  currentBrowserUrl: string
  externalUrl: string | null
}): React.JSX.Element {
  const annotateElementShortcut = useShortcutLabel('browser.annotateElement')
  const browserTourStep = useAppStore((state) =>
    state.activeContextualTourId === 'browser' ? state.activeContextualTourStepIndex : null
  )
  const localHtmlFilePath = getLocalBrowserHtmlFile(currentBrowserUrl)?.filePath ?? null
  // Why the URL check first: every other page skips the workspace-owner lookup on each store write.
  const canOpenSourceFile = useAppStore(
    (state) => localHtmlFilePath !== null && canOpenBrowserFileInWorkspaceEditor(state, worktreeId)
  )
  const openSourceFile =
    canOpenSourceFile && localHtmlFilePath !== null
      ? () => openBrowserFileSource(worktreeId, localHtmlFilePath)
      : null

  return (
    <BrowserChromeToolbar
      showTourAnchors
      pinAnnotateLabel={browserTourStep === 0}
      controls={{
        canGoBack: canGoBack || Boolean(convertedFrom),
        canGoForward: canGoForward || Boolean(convertedTo),
        // Why the fallbacks: guest history cannot survive a conversion (the guest was replaced),
        // so once it runs out Back returns across the conversion — and Forward re-crosses it —
        // instead of going dead.
        goBack: () => {
          if (canGoBack) {
            webviewRef.current?.goBack()
            return
          }
          if (convertedFrom) {
            returnAcrossBrowserPageConversion(browserPageId, convertedFrom)
          }
        },
        goForward: () => {
          if (canGoForward) {
            webviewRef.current?.goForward()
            return
          }
          if (convertedTo) {
            advanceAcrossBrowserPageConversion(browserPageId, convertedTo)
          }
        },
        reload: () => runReloadTrigger('button'),
        navigate: navigateToUrl
      }}
      addressSlot={
        <BrowserAddressBar
          pageId={browserPageId}
          value={addressBarValue}
          onChange={setAddressBarValue}
          onSubmit={submitAddressBar}
          onNavigate={navigateToUrl}
          onOpenWorkspaceDoc={(docLocation) =>
            convertBrowserPageToWorkspaceDoc(browserPageId, docLocation)
          }
          inputRef={addressBarInputRef}
          dismissSuggestionsRef={dismissAddressBarSuggestionsRef}
          leadingIcon={<SshEgressIndicator worktreeId={worktreeId} />}
          trailing={
            <>
              <BrowserPageStateChips
                browserPageId={browserPageId}
                url={currentBrowserUrl}
                viewportPresetId={viewportPresetId}
                isActive={isActive}
              />
              {openSourceFile ? <BrowserOpenSourceFileButton onOpen={openSourceFile} /> : null}
            </>
          }
          loading={loading}
          loadFailed={loadFailed}
        />
      }
      reloadControl={
        <BrowserReloadControl
          menuOpen={reloadMenuOpen}
          onMenuOpenChange={setReloadMenuOpen}
          label={reloadButtonLabel}
          showStop={reloadButtonLabelKind === 'stop'}
          showShortcutHint={reloadButtonLabelKind === 'reload'}
          reloadShortcut={reloadShortcut}
          hardReloadShortcut={hardReloadShortcut}
          onPrimary={() => runReloadTrigger('button')}
          onReload={() => runReloadTrigger('reload')}
          onHardReload={() => runReloadTrigger('hard-reload')}
        />
      }
      elementTools={{
        activeIntent: grab.state !== 'idle' ? grabIntent : null,
        onStartIntent: startGrabIntent,
        disabled: isBlankTab || markupIsActive,
        grabShortcutLabel: grabElementShortcut,
        annotateShortcutLabel: annotateElementShortcut,
        annotationCount: browserAnnotationsLength
      }}
      markup={{
        active: markupIsActive,
        disabled: isBlankTab || grab.state !== 'idle',
        onToggle: () => (markupIsActive ? markupCancel() : void markupStart()),
        canShowDiscoveryHint: isActive
      }}
      notes={notes}
      overflowMenu={(overflow) => (
        <BrowserToolbarMenu
          currentProfileId={sessionProfileId}
          workspaceId={workspaceId}
          worktreeId={worktreeId}
          browserPageId={browserPageId}
          viewportPresetId={viewportPresetId}
          onDestroyWebview={() => destroyPersistentWebview(browserPageId)}
          isActive={isActive}
          isBlankTab={isBlankTab}
          pageActions={{
            onFind: onOpenFind,
            onHardReload: () => runReloadTrigger('hard-reload'),
            onOpenDevTools: () => void window.api.browser.openDevTools({ browserPageId }),
            onOpenExternal: externalUrl ? () => void window.api.shell.openUrl(externalUrl) : null
          }}
          overflow={overflow}
        />
      )}
    />
  )
}
