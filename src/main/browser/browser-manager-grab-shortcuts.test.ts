import { beforeEach, describe, expect, it, vi } from 'vitest'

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

import { browserManager } from './browser-manager'
import {
  GRAB_GUEST_WEB_CONTENTS_ID,
  GRAB_RENDERER_WEB_CONTENTS_ID,
  resetGrabTestEnvironment
} from './browser-manager-grab-test-harness'

const { guestExecuteJavaScriptMock, guestOnMock, rendererSendMock } = grabMocks

describe('browserManager grab operations', () => {
  const primaryModifier =
    process.platform === 'darwin' ? { meta: true, control: false } : { meta: false, control: true }
  let guest: Electron.WebContents

  function pressKey(input: Pick<Electron.Input, 'key' | 'code'> & Partial<Electron.Input>) {
    const preventDefault = vi.fn()
    const event = { preventDefault }
    const keyDown = {
      type: 'keyDown',
      meta: false,
      control: false,
      shift: false,
      alt: false,
      ...input
    }
    for (const [eventName, handler] of guestOnMock.mock.calls) {
      if (eventName === 'before-input-event') {
        handler(event, keyDown)
      }
    }
    return preventDefault
  }

  beforeEach(() => {
    guest = resetGrabTestEnvironment(grabMocks)
  })

  describe('grab shortcut forwarding', () => {
    it('forwards cmd/ctrl+c from the guest when the page is not using copy', async () => {
      guestExecuteJavaScriptMock.mockResolvedValueOnce(true)
      const preventDefault = pressKey({ ...primaryModifier, key: 'c', code: 'KeyC' })

      await Promise.resolve()
      await Promise.resolve()

      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(rendererSendMock).toHaveBeenCalledWith('browser:grabModeToggle', 'tab-1', 'copy')
    })

    it('ignores a held cmd/ctrl+c so the picker is toggled once', async () => {
      pressKey({ ...primaryModifier, key: 'c', code: 'KeyC', isAutoRepeat: true })
      await Promise.resolve()
      await Promise.resolve()

      expect(guestExecuteJavaScriptMock).not.toHaveBeenCalled()
      expect(rendererSendMock).not.toHaveBeenCalled()
    })

    it('does not forward cmd/ctrl+c when the guest reports native copy should win', async () => {
      guestExecuteJavaScriptMock.mockResolvedValueOnce(false)
      const preventDefault = pressKey({ ...primaryModifier, key: 'c', code: 'KeyC' })

      await Promise.resolve()
      await Promise.resolve()
      expect(guestExecuteJavaScriptMock).toHaveBeenCalledOnce()

      expect(preventDefault).not.toHaveBeenCalled()
      expect(rendererSendMock).not.toHaveBeenCalled()
    })

    it('forwards bare s from the guest while the picker owns palette keys', async () => {
      await browserManager.setGrabMode('tab-1', true, guest, {
        paletteKeys: true,
        onShortcut: (key) =>
          rendererSendMock('browser:grabActionShortcut', { browserPageId: 'tab-1', key })
      })

      const preventDefault = pressKey({ key: 's', code: 'KeyS' })

      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(rendererSendMock).toHaveBeenCalledWith('browser:grabActionShortcut', {
        browserPageId: 'tab-1',
        key: 's'
      })
    })

    it('routes clipboard copy to a held palette pick instead of toggling the picker', async () => {
      await browserManager.setGrabMode('tab-1', true, guest, {
        scoped: true,
        paletteKeys: true,
        onShortcut: (key) =>
          rendererSendMock('browser:grabActionShortcut', { browserPageId: 'tab-1', key })
      })
      guestExecuteJavaScriptMock.mockResolvedValueOnce({
        page: { sanitizedUrl: 'https://example.com/' },
        target: { tagName: 'button' }
      })
      await expect(
        browserManager.awaitGrabSelection('tab-1', 'op-1', guest)
      ).resolves.toMatchObject({ kind: 'selected' })
      const pressCopy = (): void => {
        for (const [eventName, handler] of guestOnMock.mock.calls) {
          if (eventName === 'before-input-event') {
            handler(
              { preventDefault: vi.fn() },
              { type: 'keyDown', meta: true, key: 'c', code: 'KeyC' }
            )
          }
        }
      }

      guestExecuteJavaScriptMock.mockResolvedValueOnce(false)
      pressCopy()
      await Promise.resolve()
      expect(rendererSendMock).not.toHaveBeenCalled()

      pressCopy()
      await Promise.resolve()
      expect(rendererSendMock.mock.calls).toEqual([
        ['browser:grabActionShortcut', { browserPageId: 'tab-1', key: 'c' }]
      ])
    })
  })

  describe('guest app shortcut forwarding', () => {
    it('forwards Cmd/Ctrl+Shift+B to the renderer and prevents the guest default', () => {
      const preventDefault = pressKey({ ...primaryModifier, shift: true, code: 'KeyB', key: 'B' })

      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(rendererSendMock).toHaveBeenCalledWith(
        'ui:browserPageTabShortcut',
        expect.objectContaining({ code: 'KeyB', shift: true })
      )
    })

    // Default annotate chord: Cmd+Shift+C on macOS, Alt+Shift+N elsewhere.
    const annotateChord =
      process.platform === 'darwin'
        ? { meta: true, control: false, alt: false, shift: true, code: 'KeyC', key: 'C' }
        : { meta: false, control: false, alt: true, shift: true, code: 'KeyN', key: 'N' }

    it('forwards the annotate chord once, skipping the copy-only page probe', () => {
      guestOnMock.mockClear()
      browserManager.registerGuest({
        browserPageId: 'tab-1',
        workspaceId: 'workspace-1',
        webContentsId: GRAB_GUEST_WEB_CONTENTS_ID,
        rendererWebContentsId: GRAB_RENDERER_WEB_CONTENTS_ID
      })
      // Registration also reports audio state; this test is about the chord.
      rendererSendMock.mockClear()

      const preventDefault = pressKey(annotateChord)

      expect(guestExecuteJavaScriptMock).not.toHaveBeenCalled()
      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(rendererSendMock.mock.calls).toEqual([['browser:grabModeToggle', 'tab-1', 'annotate']])
    })

    // A client-hosted guest registers no workspace, and its pane has no annotate to arm.
    it('leaves the annotate chord to a page with no local workspace', () => {
      const preventDefault = pressKey(annotateChord)

      expect(preventDefault).not.toHaveBeenCalled()
      expect(rendererSendMock).not.toHaveBeenCalled()
    })
  })
})
