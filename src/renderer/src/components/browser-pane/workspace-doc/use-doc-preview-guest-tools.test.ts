// @vitest-environment happy-dom
import { useRef } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserApi } from '../../../../../preload/api/browser-api'
import { BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX } from '../../../../../shared/browser-annotation-viewport-bridge'
import type { BrowserPageAnnotation } from '../../../../../shared/browser-grab-types'
import { useAppStore } from '@/store'
import { makeAnnotation } from '@/store/slices/browser-annotation-test-fixture'
import { installClientHostedPaneApi } from '../client-hosted-browser-pane-test-rig'
import { getBrowserOverlayAnchor } from '../describe-page/browser-annotation-geometry'
import { attachDocPreviewWebview } from './doc-preview-webview-attach'
import { useDocPreviewGuestTools } from './use-doc-preview-guest-tools'

const PREVIEW_ID = 'browser-page-9f2c'
const FIRST_GRANT = 'a'.repeat(32)
const SECOND_GRANT = 'b'.repeat(32)
const setAnnotationViewportBridge = vi.fn<BrowserApi['setAnnotationViewportBridge']>()
const setGrabMode = vi.fn<BrowserApi['setGrabMode']>()
const awaitGrabSelection = vi.fn<BrowserApi['awaitGrabSelection']>()
let previousNotes: Record<string, BrowserPageAnnotation[]>
let previousApi: PropertyDescriptor | undefined

function mount(grantId: string | null) {
  return renderHook(
    ({ grant }: { grant: string | null }) => {
      const webviewRef = useRef<Electron.WebviewTag | null>(null)
      const containerRef = useRef<HTMLDivElement | null>(null)
      return useDocPreviewGuestTools({
        previewId: PREVIEW_ID,
        worktreeId: 'wt-1',
        grantId: grant,
        webviewRef,
        containerRef,
        toolsReady: grant !== null,
        isActive: true
      })
    },
    { initialProps: { grant: grantId } }
  )
}

beforeEach(() => {
  previousNotes = useAppStore.getState().browserAnnotationsByPageId
  previousApi = Object.getOwnPropertyDescriptor(window, 'api')
  setAnnotationViewportBridge.mockReset().mockResolvedValue(true)
  setGrabMode.mockReset().mockResolvedValue({ ok: true })
  awaitGrabSelection.mockReset().mockImplementation(() => new Promise(() => {}))
  installClientHostedPaneApi({
    browser: {
      setAnnotationViewportBridge,
      setGrabMode,
      awaitGrabSelection,
      cancelGrab: async () => true,
      captureSelectionScreenshot: async () => ({ ok: false, reason: 'fixture' })
    }
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ browserAnnotationsByPageId: previousNotes })
  if (previousApi) {
    Object.defineProperty(window, 'api', previousApi)
  } else {
    Reflect.deleteProperty(window, 'api')
  }
})

describe('preview annotation guest lifecycle', () => {
  it('retains saved notes under the browser page through a grant replacement', async () => {
    const saved = makeAnnotation(PREVIEW_ID)
    useAppStore.setState({ browserAnnotationsByPageId: { [PREVIEW_ID]: [saved] } })
    const { result, rerender } = mount(FIRST_GRANT)
    expect(result.current.annotationSend.browserAnnotations).toEqual([saved])

    rerender({ grant: null })
    expect(result.current.elementTools.disabled).toBe(true)
    expect(setAnnotationViewportBridge).toHaveBeenLastCalledWith(
      expect.objectContaining({ browserPageId: PREVIEW_ID, enabled: false })
    )
    rerender({ grant: SECOND_GRANT })

    expect(result.current.annotationSend.browserAnnotations).toEqual([saved])
    expect(setAnnotationViewportBridge).toHaveBeenLastCalledWith(
      expect.objectContaining({ browserPageId: PREVIEW_ID, enabled: true })
    )
    await act(async () => result.current.elementTools.onStartIntent('annotate'))
    expect(setGrabMode).toHaveBeenLastCalledWith({ browserPageId: PREVIEW_ID, enabled: true })
  })

  it('keeps the bridge off before a preview has a grant, even with saved notes', () => {
    useAppStore.setState({
      browserAnnotationsByPageId: { [PREVIEW_ID]: [makeAnnotation(PREVIEW_ID)] }
    })
    const { result } = mount(null)

    expect(result.current.elementTools.disabled).toBe(true)
    expect(setAnnotationViewportBridge).not.toHaveBeenCalled()
  })

  it('moves the card from a live report and cancels its draft when the main document reloads', async () => {
    const selected = makeAnnotation(PREVIEW_ID).payload
    selected.page.viewportWidth = 900
    selected.target.rectPage = { x: 40, y: 300, width: 120, height: 30 }
    selected.target.rectViewport = { x: 40, y: 300, width: 120, height: 30 }
    awaitGrabSelection.mockImplementation(async ({ opId }) => ({
      opId,
      kind: 'selected',
      payload: selected
    }))
    const { result } = mount(FIRST_GRANT)
    await act(async () => result.current.elementTools.onStartIntent('annotate'))
    expect(result.current.grabAnnotations.pendingAnnotationPayload).not.toBeNull()
    const token = setAnnotationViewportBridge.mock.lastCall?.[0].token
    const previewContainer = document.createElement('div')
    document.body.appendChild(previewContainer)
    const attached = attachDocPreviewWebview({
      previewId: PREVIEW_ID,
      container: previewContainer,
      url: 'quirky-preview://grant/index.html',
      ariaLabel: 'HTML preview',
      onLoadStarted: vi.fn(),
      onLoadStopped: vi.fn(),
      onLoadFailed: vi.fn(),
      onNavigated: vi.fn(),
      onTitleUpdated: vi.fn(),
      onGuestDocumentEvent: result.current.handleGuestDocumentEvent
    })
    const pane = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 900, height: 900 }) }
    const cardY = (): number =>
      getBrowserOverlayAnchor(selected, pane, pane, result.current.browserOverlayViewport).y
    const sendViewport = (bridgeToken: string): void => {
      const report = JSON.stringify({
        scrollX: 0,
        scrollY: 0,
        viewportWidth: 900,
        target: { x: 40, y: 120, width: 120, height: 30 }
      })
      const message = `${BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX}${bridgeToken}:${report}`
      act(() =>
        attached.webview.dispatchEvent(Object.assign(new Event('console-message'), { message }))
      )
    }
    const startDocument = (): void => {
      act(() => {
        attached.webview.dispatchEvent(
          Object.assign(new Event('did-start-navigation'), { isMainFrame: true, isInPlace: false })
        )
      })
    }

    try {
      expect(cardY()).toBe(330)
      sendViewport('wrong-token')
      expect(cardY()).toBe(330)
      sendViewport(token ?? '')
      expect(cardY()).toBe(150)

      startDocument()
      expect(result.current.grabAnnotations.pendingAnnotationPayload).toBeNull()
      expect(cardY()).toBe(330)
      await act(async () => result.current.elementTools.onStartIntent('annotate'))
      attached.detach()
      startDocument()
      expect(result.current.grabAnnotations.pendingAnnotationPayload).not.toBeNull()
    } finally {
      attached.detach()
      previewContainer.remove()
    }
  })
})
