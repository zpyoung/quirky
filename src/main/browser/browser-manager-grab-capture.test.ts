import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_GRAB_CLEAN_HOST_BUDGET_MS } from '../../shared/browser-grab-clean-capture'
import { GRAB_BUDGET } from '../../shared/browser-grab-types'

const grabMocks = vi.hoisted(() => ({
  webContentsFromIdMock: vi.fn(),
  guestOnMock: vi.fn(),
  guestOffMock: vi.fn(),
  guestSetBackgroundThrottlingMock: vi.fn(),
  guestSetWindowOpenHandlerMock: vi.fn(),
  guestExecuteJavaScriptMock: vi.fn(),
  guestExecuteJavaScriptInIsolatedWorldMock: vi.fn(),
  guestIsDestroyedMock: vi.fn(() => false),
  guestGetZoomFactorMock: vi.fn(() => 1),
  guestCapturePageMock: vi.fn(),
  menuBuildFromTemplateMock: vi.fn(),
  rendererSendMock: vi.fn(),
  rendererIsDestroyedMock: vi.fn(() => false)
}))

vi.mock('electron', () => ({
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: grabMocks.menuBuildFromTemplateMock },
  webContents: { fromId: grabMocks.webContentsFromIdMock }
}))

import { RuntimeBrowserGrab } from '../runtime/browser/browser-grab-commands'
import { RuntimeBrowserPageRegistry } from '../runtime/runtime-browser-page-registry'
import { browserManager } from './browser-manager'
import { captureCleanBrowserPage, setBrowserGrabMode } from './browser-grab-mode-sequencer'
import {
  GRAB_RENDERER_WEB_CONTENTS_ID,
  resetGrabTestEnvironment
} from './browser-manager-grab-test-harness'

const { guestCapturePageMock, guestExecuteJavaScriptMock } = grabMocks

describe('browserManager grab operations', () => {
  let guest: Electron.WebContents

  beforeEach(() => {
    guest = resetGrabTestEnvironment(grabMocks)
  })

  describe('captureSelectionScreenshot', () => {
    it('captures, crops, and converts screenshot dimensions back to CSS pixels', async () => {
      const cropMock = vi.fn(() => ({
        toPNG: vi.fn(() => Buffer.from('png-data'))
      }))
      guestCapturePageMock.mockResolvedValue({
        isEmpty: vi.fn(() => false),
        getSize: vi.fn(() => ({ width: 2000, height: 1000 })),
        crop: cropMock
      })
      guestExecuteJavaScriptMock.mockImplementation(async (script: string) =>
        script === 'window.innerWidth' ? 1000 : undefined
      )

      const screenshot = await browserManager.captureSelectionScreenshot(
        'tab-1',
        { x: 10, y: 20, width: 100, height: 50 },
        guest
      )

      expect(cropMock).toHaveBeenCalledWith({ x: 20, y: 40, width: 200, height: 100 })
      expect(screenshot).toEqual({
        mimeType: 'image/png',
        dataUrl: `data:image/png;base64,${Buffer.from('png-data').toString('base64')}`,
        width: 100,
        height: 50
      })
    })

    it('omits screenshots that exceed the byte budget', async () => {
      const oversizedBuffer = Buffer.alloc(GRAB_BUDGET.screenshotMaxBytes + 1)
      guestCapturePageMock.mockResolvedValue({
        isEmpty: vi.fn(() => false),
        getSize: vi.fn(() => ({ width: 1000, height: 500 })),
        crop: vi.fn(() => ({
          toPNG: vi.fn(() => oversizedBuffer)
        }))
      })
      guestExecuteJavaScriptMock.mockImplementation(async (script: string) =>
        script === 'window.innerWidth' ? 1000 : undefined
      )

      const screenshot = await browserManager.captureSelectionScreenshot(
        'tab-1',
        { x: 0, y: 0, width: 100, height: 50 },
        guest
      )

      expect(screenshot).toBeNull()
    })

    it('uses the current picked geometry instead of the caller rect and drops moved picks', async () => {
      await browserManager.setGrabMode('tab-1', true, guest, { scoped: true })
      const crop = vi.fn(() => ({ toPNG: () => Buffer.from('picked pixels') }))
      guestCapturePageMock.mockResolvedValue({
        isEmpty: () => false,
        getSize: () => ({ width: 1000, height: 500 }),
        crop
      })
      const actual = { x: 100, y: 40, width: 140, height: 70, viewportWidth: 1000 }
      const stale = { x: 1, y: 2, width: 3, height: 4 }
      guestExecuteJavaScriptMock.mockResolvedValueOnce(actual).mockResolvedValueOnce(actual)
      await expect(
        browserManager.captureSelectionScreenshot('tab-1', stale, guest, 'pick-1')
      ).resolves.toMatchObject({ width: 140, height: 70 })
      expect(crop).toHaveBeenCalledWith({ x: 100, y: 40, width: 140, height: 70 })

      guestExecuteJavaScriptMock
        .mockResolvedValueOnce(actual)
        .mockResolvedValueOnce({ ...actual, y: 41 })
      await expect(
        browserManager.captureSelectionScreenshot('tab-1', stale, guest, 'pick-1')
      ).resolves.toBeNull()
    })
  })

  it('restores overlays before rearming and discards the superseded native pixels', async () => {
    const started = Promise.withResolvers<void>()
    const pixels = Promise.withResolvers<{ isEmpty: () => boolean }>()
    const restoring = Promise.withResolvers<void>()
    const restore = Promise.withResolvers<boolean>()
    grabMocks.guestExecuteJavaScriptInIsolatedWorldMock
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(() => {
        restoring.resolve()
        return restore.promise
      })
    guestCapturePageMock.mockImplementationOnce(() => {
      started.resolve()
      return pixels.promise
    })
    const resolveGuest = (): Electron.WebContents => guest
    const draw = captureCleanBrowserPage('tab-1', resolveGuest, {
      owner: 'runtime',
      requestId: 'draw-capture'
    })
    await started.promise
    const pick = setBrowserGrabMode('tab-1', true, resolveGuest, {
      owner: 'runtime',
      requestId: 'next-pick'
    })
    try {
      await restoring.promise
      expect(browserManager.hasGrabPicker('tab-1', guest)).toBe(false)
      restore.resolve(true)

      await expect(draw).resolves.toBeNull()
      await expect(pick).resolves.toEqual({ ok: true })
      pixels.resolve({ isEmpty: () => false })
      expect(browserManager.hasGrabPicker('tab-1', guest)).toBe(true)
    } finally {
      restore.resolve(true)
      pixels.resolve({ isEmpty: () => false })
      await Promise.all([draw, pick])
    }
  })

  it('bounds Grab clean capture across workspace lookup and queued teardown, without a late capture', async () => {
    vi.useFakeTimers()
    const started = Promise.withResolvers<void>()
    const unblockTeardown = Promise.withResolvers<boolean>()
    const workspace = Promise.withResolvers<{ id: string }>()
    browserManager.registerGuest({
      browserPageId: 'tab-1',
      webContentsId: guest.id,
      rendererWebContentsId: GRAB_RENDERER_WEB_CONTENTS_ID,
      worktreeId: 'folder'
    })
    guestExecuteJavaScriptMock.mockClear()
    guestCapturePageMock.mockReset().mockImplementation(async (rect?: Electron.Rectangle) =>
      rect
        ? null
        : {
            isEmpty: () => false,
            getSize: () => ({ width: 640, height: 480 }),
            toJPEG: () => Buffer.from('fresh pixels')
          }
    )
    const pages = new RuntimeBrowserPageRegistry()
    const grab = new RuntimeBrowserGrab({
      getRuntimeBrowserPageRegistry: () => pages,
      resolveBrowserWorkspace: () => workspace.promise
    })
    const target = { page: 'tab-1', worktree: 'id:folder' }
    guestExecuteJavaScriptMock.mockImplementationOnce(() => {
      started.resolve()
      return unblockTeardown.promise
    })
    const earlier = setBrowserGrabMode('tab-1', false, () => guest, {
      owner: 'runtime',
      requestId: 'earlier-teardown'
    })
    const abort = new AbortController()
    try {
      await started.promise
      const expired = grab.browserGrabCaptureClean(
        { ...target, requestId: 'expired' },
        abort.signal
      )
      let settled = false
      void expired.then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(250)
      workspace.resolve({ id: 'folder' })
      await vi.advanceTimersByTimeAsync(BROWSER_GRAB_CLEAN_HOST_BUDGET_MS - 251)
      expect(settled).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toBe(true)
      await expect(expired).resolves.toBeNull()

      unblockTeardown.resolve(true)
      await earlier
      expect(guestCapturePageMock).not.toHaveBeenCalledWith(undefined, { stayHidden: true })
      await expect(
        grab.browserGrabCaptureClean({ ...target, requestId: 'retry' })
      ).resolves.toEqual({
        dataUrl: 'data:image/jpeg;base64,ZnJlc2ggcGl4ZWxz',
        width: 640,
        height: 480
      })
      expect(guestExecuteJavaScriptMock).toHaveBeenCalledTimes(2)
      expect(guestCapturePageMock.mock.calls.filter(([rect]) => rect === undefined)).toHaveLength(1)
    } finally {
      abort.abort()
      unblockTeardown.resolve(true)
      await earlier
      vi.useRealTimers()
    }
  })

  describe('extractHoverPayload', () => {
    it('returns a clamped payload when the guest reports a hovered element', async () => {
      guestExecuteJavaScriptMock.mockResolvedValueOnce({
        page: {
          sanitizedUrl: 'https://example.com/path?token=secret#hash',
          title: 'Hover target',
          viewportWidth: 1200,
          viewportHeight: 800,
          scrollX: 0,
          scrollY: 0,
          devicePixelRatio: 2,
          capturedAt: '2026-04-10T00:00:00.000Z'
        },
        target: {
          tagName: 'div',
          selector: 'div.card',
          textSnippet: 'x'.repeat(500),
          htmlSnippet: '<div>Hover</div>',
          attributes: {
            href: 'https://example.com/path?api_key=secret',
            onclick: 'alert(1)'
          },
          accessibility: {
            role: 'generic',
            accessibleName: 'Card',
            ariaLabel: null,
            ariaLabelledBy: null
          },
          rectViewport: { x: 5, y: 10, width: 50, height: 25 },
          rectPage: { x: 5, y: 10, width: 50, height: 25 },
          computedStyles: {
            display: 'block',
            position: 'relative',
            width: '50px',
            height: '25px',
            margin: '0',
            padding: '0',
            color: '#000',
            backgroundColor: '#fff',
            border: 'none',
            borderRadius: '0',
            fontFamily: 'sans-serif',
            fontSize: '14px',
            fontWeight: '400',
            lineHeight: '20px',
            textAlign: 'left',
            zIndex: '1'
          }
        },
        nearbyText: [],
        ancestorPath: [],
        screenshot: null
      })

      const payload = await browserManager.extractHoverPayload('tab-1', guest)

      expect(payload).not.toBeNull()
      expect(payload?.page.sanitizedUrl).toBe('https://example.com/path')
      expect(payload?.target.textSnippet).toContain('(truncated)')
      expect(payload?.target.attributes.href).toBe('[redacted]')
      expect(payload?.target.attributes.onclick).toBeUndefined()
    })

    it('returns null for structurally invalid guest payloads', async () => {
      guestExecuteJavaScriptMock.mockResolvedValueOnce({ page: { title: 'missing-target' } })

      const payload = await browserManager.extractHoverPayload('tab-1', guest)

      expect(payload).toBeNull()
    })
  })
})
