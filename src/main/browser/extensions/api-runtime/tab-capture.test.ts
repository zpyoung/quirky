import { describe, expect, it, vi } from 'vitest'
import { setBrowserGuestSemanticVisibility } from '../../browser-guest-visibility-state'
import { bindVisibleExtensionCaptureDocument, captureVisibleExtensionTab } from './tab-capture'
import type { ExtensionTabSnapshot } from './tabs-api'

function fixture() {
  const session = {}
  const frame = { url: 'https://example.test/', isDestroyed: () => false }
  const data = Buffer.from('image')
  const capturePage = vi.fn(async () => ({
    isEmpty: () => false,
    getSize: () => ({ width: 60, height: 60 }),
    toPNG: () => data
  }))
  let onNavigation: ((event: { isMainFrame: boolean }) => void) | undefined
  const guest = {
    session,
    mainFrame: frame,
    getURL: () => frame.url,
    getTitle: () => 'Example',
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    getType: () => 'webview',
    on: (_event: string, listener: typeof onNavigation) => {
      onNavigation = listener
    },
    capturePage
    // SAFETY: The mock implements every native member exercised by capture admission.
  } as unknown as Electron.WebContents
  const tab = {
    id: 1,
    windowId: 4,
    index: 0,
    active: true,
    status: 'complete',
    audible: false,
    muted: false,
    contents: guest,
    guest
  } as const
  let snapshot: ExtensionTabSnapshot = { tabs: [tab], currentWindowId: 4 }
  setBrowserGuestSemanticVisibility(guest, true)
  const gesture = {
    id: tab.id,
    windowId: tab.windowId,
    contents: guest,
    current: () => true,
    expires: Number.MAX_SAFE_INTEGER,
    captureCurrent: bindVisibleExtensionCaptureDocument(guest)
  }
  return {
    capturePage,
    setVisible: (visible: boolean) => setBrowserGuestSemanticVisibility(guest, visible),
    replaceTab: (substitute: Electron.WebContents) => {
      snapshot = { ...snapshot, tabs: [{ ...tab, guest: substitute }] }
    },
    guest,
    navigate: () => onNavigation?.({ isMainFrame: true }),
    capture: (args: unknown = [{ format: 'png' }], receipt = true, requestedSession = session) =>
      captureVisibleExtensionTab(
        args,
        requestedSession,
        () => snapshot,
        () => true,
        () => (receipt ? gesture : undefined)
      )
  }
}

describe('extension guest capture', () => {
  it('captures the exact painted guest without changing its visibility', async () => {
    const browser = fixture()
    await expect(browser.capture()).resolves.toEqual({
      ok: true,
      value: 'data:image/png;base64,aW1hZ2U='
    })
    expect(browser.capturePage).toHaveBeenCalledWith(undefined, {
      stayHidden: true,
      stayAwake: false
    })
  })

  it('does not capture an unrelated window, another Session, hidden guest, or changed document', async () => {
    const browser = fixture()
    await expect(browser.capture([3, { format: 'png' }])).resolves.toMatchObject({ ok: false })
    await expect(browser.capture([], false)).resolves.toMatchObject({ ok: false })
    await expect(browser.capture([], true, {})).resolves.toMatchObject({ ok: false })
    browser.setVisible(false)
    await expect(browser.capture()).resolves.toMatchObject({ ok: false })
    browser.setVisible(true)
    browser.navigate()
    await expect(browser.capture()).resolves.toMatchObject({ ok: false })
    expect(browser.capturePage).not.toHaveBeenCalled()
  })

  it('drops an in-flight image if the original tab guest is replaced', async () => {
    const browser = fixture()
    const pending = browser.capture()
    browser.replaceTab(fixture().guest)
    await expect(pending).resolves.toMatchObject({ ok: false })
  })
})
