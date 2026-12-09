import type { MutableRefObject, RefObject } from 'react'
import type { BrowserPage as BrowserPageState } from '../../../../../shared/browser-workspace-types'
import type { GrabModeHook } from '../annotate/useGrabMode'
import { BrowserPageToolbar } from './browser-page-toolbar'
import { BrowserPageDownloadList } from '../navigate/browser-page-download-list'
import { BrowserPageChromeBanners } from './browser-page-chrome-banners'
import { RemoteHostBrowserControlBanner } from './remote-host-browser-control-banner'
import type { useBrowserPageReloadActions } from '../navigate/use-browser-page-reload-actions'
import type { BrowserResourceNotice } from '../navigate/use-browser-page-resource-notices'
import type { useBrowserPageNavigationDownloads } from '../navigate/use-browser-page-navigation-downloads'
import type { BrowserPageGrabAnnotations } from '../annotate/use-browser-page-grab-annotations'
import type { BrowserPageAnnotationSend } from '../annotate/use-browser-page-annotation-send'
import type {
  BrowserChromeElementTools,
  BrowserChromeMarkupTool,
  BrowserChromeNoteActions
} from './browser-annotate-split-button'

export function BrowserPageChromeHeader({
  chromeHeaderRef,
  browserTab,
  workspaceId,
  worktreeId,
  sessionProfileId,
  isActive,
  webviewRef,
  addressBarInputRef,
  dismissAddressBarSuggestionsRef,
  reload,
  nav,
  grab,
  grabAnnotations,
  annotationSend,
  elementTools,
  notes,
  onOpenFind,
  markup,
  currentBrowserUrl,
  externalUrl,
  isBlankTab,
  resourceNotice,
  setResourceNotice
}: {
  chromeHeaderRef: RefObject<HTMLDivElement | null>
  browserTab: BrowserPageState
  workspaceId: string
  worktreeId: string
  sessionProfileId: string | null
  isActive: boolean
  webviewRef: MutableRefObject<Electron.WebviewTag | null>
  addressBarInputRef: MutableRefObject<HTMLInputElement | null>
  dismissAddressBarSuggestionsRef: MutableRefObject<(() => void) | null>
  reload: ReturnType<typeof useBrowserPageReloadActions>
  nav: ReturnType<typeof useBrowserPageNavigationDownloads>
  grab: GrabModeHook
  grabAnnotations: BrowserPageGrabAnnotations
  annotationSend: BrowserPageAnnotationSend
  elementTools: BrowserChromeElementTools
  notes: BrowserChromeNoteActions
  onOpenFind: () => void
  markup: BrowserChromeMarkupTool
  currentBrowserUrl: string
  externalUrl: string | null
  isBlankTab: boolean
  resourceNotice: BrowserResourceNotice | null
  setResourceNotice: (notice: string | null) => void
}): React.JSX.Element {
  return (
    <div ref={chromeHeaderRef} className="pointer-events-auto shrink-0">
      <BrowserPageToolbar
        browserPageId={browserTab.id}
        workspaceId={workspaceId}
        worktreeId={worktreeId}
        sessionProfileId={sessionProfileId}
        viewportPresetId={browserTab.viewportPresetId ?? null}
        isActive={isActive}
        canGoBack={browserTab.canGoBack}
        canGoForward={browserTab.canGoForward}
        convertedFrom={browserTab.convertedFrom ?? null}
        convertedTo={browserTab.convertedTo ?? null}
        loading={browserTab.loading}
        loadFailed={browserTab.loadError !== null}
        webviewRef={webviewRef}
        reloadMenuOpen={reload.reloadMenuOpen}
        setReloadMenuOpen={reload.setReloadMenuOpen}
        reloadButtonLabel={reload.reloadButtonLabel}
        reloadButtonLabelKind={reload.reloadButtonLabelKind}
        reloadShortcut={reload.reloadShortcut}
        hardReloadShortcut={reload.hardReloadShortcut}
        runReloadTrigger={reload.runReloadTrigger}
        addressBarValue={nav.addressBarValue}
        setAddressBarValue={nav.setAddressBarValue}
        submitAddressBar={nav.submitAddressBar}
        navigateToUrl={nav.navigateToUrl}
        addressBarInputRef={addressBarInputRef}
        dismissAddressBarSuggestionsRef={dismissAddressBarSuggestionsRef}
        elementTools={elementTools}
        isBlankTab={isBlankTab}
        markup={markup}
        notes={notes}
        onOpenFind={onOpenFind}
        currentBrowserUrl={currentBrowserUrl}
        externalUrl={externalUrl}
      />
      {isActive ? <RemoteHostBrowserControlBanner browserPageId={browserTab.id} /> : null}
      <BrowserPageDownloadList
        visibleDownloads={nav.visibleDownloads}
        onOpenDownloadedFile={nav.handleOpenDownloadedFile}
        onShowDownloadedFile={nav.handleShowDownloadedFile}
        onDismissDownload={nav.dismissBrowserDownload}
      />
      <BrowserPageChromeBanners
        resourceNotice={resourceNotice}
        setResourceNotice={setResourceNotice}
        onReloadPage={() => reload.reloadWebviewOrRecoverGuest(false)}
        tools={{ grab, grabAnnotations, annotationSend }}
        worktreeId={worktreeId}
      />
    </div>
  )
}
