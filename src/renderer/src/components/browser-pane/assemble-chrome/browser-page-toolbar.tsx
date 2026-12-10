import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useAppStore } from '@/store'
import { openPageInSystemBrowser } from '../describe-page/open-page-in-system-browser'
import type { BrowserReloadTrigger } from '../navigate/browser-reload-action'
import BrowserAddressBar from './BrowserAddressBar'
import { BrowserChromeToolbar } from './browser-chrome-toolbar'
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
import type {
  BrowserPageConversionOrigin,
  BrowserViewportPresetId
} from '../../../../../shared/browser-workspace-types'
import {
  advanceAcrossBrowserPageConversion,
  returnAcrossBrowserPageConversion
} from '@/lib/browser-page-conversion-history'
import { convertBrowserPageToWorkspaceDoc } from '@/lib/file-preview'
import type {
  BrowserChromeElementTools,
  BrowserChromeMarkupTool,
  BrowserChromeNoteActions
} from './browser-annotate-split-button'
import { BrowserExtensionControls } from './browser-extension-controls'
import { BrowserWebStoreInstallButton } from './browser-web-store-install-button'
import { parseChromeWebStoreExtensionId } from '../../../../../shared/browser-extensions'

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
  elementTools,
  isBlankTab,
  markup,
  notes,
  onOpenFind,
  currentBrowserUrl,
  externalUrl,
  extensionPanelSlot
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
  elementTools: BrowserChromeElementTools
  isBlankTab: boolean
  markup: BrowserChromeMarkupTool
  notes: BrowserChromeNoteActions
  onOpenFind: () => void
  currentBrowserUrl: string
  externalUrl: string | null
  extensionPanelSlot: HTMLElement | null
}): React.JSX.Element {
  const extensionRequest = window.api?.browser?.extensionSurfaces
  const installRequest = window.api?.browser?.extensions
  const storeId = installRequest ? parseChromeWebStoreExtensionId(currentBrowserUrl) : null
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
      closeTabOwner={{ worktreeId, browserPageId }}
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
      extensionControl={
        isActive ? (
          <>
            {extensionRequest ? (
              <BrowserExtensionControls
                key={browserPageId}
                browserPageId={browserPageId}
                request={extensionRequest}
                sidePanelSlot={extensionPanelSlot}
              />
            ) : null}
            {storeId && installRequest ? (
              <BrowserWebStoreInstallButton
                key={storeId}
                browserPageId={browserPageId}
                request={installRequest}
              />
            ) : null}
          </>
        ) : null
      }
      elementTools={elementTools}
      markup={markup}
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
            onOpenExternal: externalUrl
              ? () => openPageInSystemBrowser(externalUrl, { worktreeId })
              : null
          }}
          overflow={overflow}
        />
      )}
    />
  )
}
