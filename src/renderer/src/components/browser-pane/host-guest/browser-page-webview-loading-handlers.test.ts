// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import type { BrowserLoadError } from '../../../../../shared/browser-workspace-types'
import { createBrowserPageWebviewLoadingHandlers } from './browser-page-webview-loading-handlers'

function createRig(options: {
  guestUrl: string
  srcUrl: string
  savedUrl: string
  loadError?: BrowserLoadError | null
}) {
  const stub = {
    getURL: () => options.guestUrl,
    getTitle: () => '',
    canGoBack: () => false,
    canGoForward: () => false,
    src: options.srcUrl
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: loading handlers only read these webview getters and src.
  const webview = stub as unknown as Electron.WebviewTag
  const onUpdatePageState = vi.fn()
  const onSetUrl = vi.fn()
  const setAddressBarValue = vi.fn()
  const activeLoadFailureRef = { current: options.loadError ?? null }
  const handlers = createBrowserPageWebviewLoadingHandlers({
    webview,
    browserTabId: 'page-1',
    faviconUrlRef: { current: null },
    browserTabUrlRef: { current: options.savedUrl },
    addressBarValueRef: { current: options.savedUrl },
    addressBarInputRef: { current: null },
    activeLoadFailureRef,
    lastKnownWebviewUrlRef: { current: options.savedUrl },
    keepAddressBarFocusRef: { current: false },
    recoveryNavigationValidationRef: { current: null },
    invalidateBrowserAnnotationDocumentRef: { current: vi.fn() },
    onUpdatePageStateRef: { current: onUpdatePageState },
    onSetUrlRef: { current: onSetUrl },
    setBrowserOverlayViewport: vi.fn(),
    setAddressBarValue,
    focusAddressBarNow: () => false
  })
  return { handlers, onUpdatePageState, onSetUrl, setAddressBarValue, activeLoadFailureRef }
}

describe('browser page webview loading handlers', () => {
  it('keeps the saved destination when a rebuilt guest stops on about:blank before its target commits', () => {
    const rig = createRig({
      guestUrl: 'about:blank',
      srcUrl: 'https://restored.internal/app',
      savedUrl: 'https://restored.internal/app'
    })

    rig.handlers.handleDidStopLoading()

    expect(rig.onSetUrl).not.toHaveBeenCalled()
    expect(rig.setAddressBarValue).not.toHaveBeenCalled()
    expect(rig.onUpdatePageState).not.toHaveBeenCalled()
  })

  it('keeps the saved destination and failure when a rebuilt guest fails before leaving about:blank', () => {
    const loadError: BrowserLoadError = {
      code: -106,
      description: 'ERR_INTERNET_DISCONNECTED',
      validatedUrl: 'https://restored.internal/app'
    }
    const rig = createRig({
      guestUrl: 'about:blank',
      srcUrl: 'https://restored.internal/app',
      savedUrl: 'https://restored.internal/app',
      loadError
    })

    rig.handlers.handleDidStopLoading()

    expect(rig.onSetUrl).not.toHaveBeenCalled()
    expect(rig.setAddressBarValue).not.toHaveBeenCalled()
    expect(rig.activeLoadFailureRef.current).toEqual(loadError)
    expect(rig.onUpdatePageState).toHaveBeenCalledWith(
      'page-1',
      expect.objectContaining({ loading: false, loadError })
    )
  })
})
