/**
 * E2E tests for the browser tab: creating browser tabs and state retention.
 *
 * User Prompt:
 * - Browser works and also retains state when switching tabs etc.
 */

import { test, expect } from './helpers/quirky-app'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  waitForSessionReady,
  waitForActiveWorktree,
  getActiveWorktreeId,
  getActiveTabType,
  getBrowserTabs,
  ensureTerminalVisible
} from './helpers/store'
import { startBrowserLinkServer } from './helpers/browser-link-server'

type CreatedBrowserTab = {
  id: string
  pageId: string | null
}

async function createBrowserTab(
  page: Parameters<typeof getActiveWorktreeId>[0],
  worktreeId: string,
  url?: string,
  title = 'New Browser Tab'
): Promise<CreatedBrowserTab | null> {
  return page.evaluate(
    ({ targetWorktreeId, targetUrl, targetTitle }) => {
      const store = window.__store
      if (!store) {
        return null
      }

      const state = store.getState()
      const tab = state.createBrowserTab(
        targetWorktreeId,
        targetUrl ?? state.browserDefaultUrl ?? 'about:blank',
        {
          title: targetTitle,
          activate: true
        }
      )
      return { id: tab.id, pageId: tab.activePageId ?? null }
    },
    { targetWorktreeId: worktreeId, targetUrl: url, targetTitle: title }
  )
}

async function switchToBrowserTab(
  page: Parameters<typeof getActiveWorktreeId>[0],
  worktreeId: string,
  browserTabId: string
): Promise<void> {
  await page.evaluate(
    ({ targetWorktreeId, targetBrowserTabId }) => {
      const store = window.__store
      if (!store) {
        return
      }

      const state = store.getState()
      if (
        (state.browserTabsByWorktree[targetWorktreeId] ?? []).some(
          (tab) => tab.id === targetBrowserTabId
        )
      ) {
        state.setActiveBrowserTab(targetBrowserTabId)
      }
    },
    { targetWorktreeId: worktreeId, targetBrowserTabId: browserTabId }
  )
}

async function startBrowserFormServer(host = '127.0.0.1'): Promise<{
  url: (label: string) => string
  close: () => Promise<void>
}> {
  const server = createServer((request, response) => {
    const label = new URL(request.url ?? '/', 'http://127.0.0.1').pathname.slice(1)
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    response.end(`
      <!doctype html>
      <html>
        <body>
          <label>${label}<input id="q" /></label>
        </body>
      </html>
    `)
  })
  await new Promise<void>((resolve) => server.listen(0, host, resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: (label: string) => `http://${host}:${port}/${encodeURIComponent(label)}`,
    close: () => closeServer(server)
  }
}

async function startBrowserWindowCloseServer(): Promise<{
  url: string
  sourceUrl: string
  close: () => Promise<void>
}> {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    if (pathname === '/source') {
      response.end(`
        <!doctype html>
        <html>
          <head><title>Close link source</title></head>
          <body><a id="window-close-link" href="/window-close" target="_blank">Open close page</a></body>
        </html>
      `)
      return
    }
    response.end(`
      <!doctype html>
      <html>
        <head><title>Window close repro</title></head>
        <body>
          <button id="attempt-close">Close this page</button>
          <p id="s">Waiting to close</p>
          <script>
            document.getElementById('attempt-close').addEventListener('click', () => {
              window.close()
              setTimeout(() => {
                document.getElementById('s').textContent = 'window.close() was blocked.'
              }, 200)
            })
          </script>
        </body>
      </html>
    `)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}/window-close`,
    sourceUrl: `http://127.0.0.1:${port}/source`,
    close: () => closeServer(server)
  }
}

async function readBrowserWindowCloseStatus(
  page: Parameters<typeof getActiveWorktreeId>[0],
  browserTabId: string
): Promise<string> {
  return page.evaluate(async (targetBrowserTabId) => {
    const slot = document.querySelector(`[data-browser-overlay-tab-id="${targetBrowserTabId}"]`)
    const webview = slot?.querySelector('webview') as Electron.WebviewTag | null
    if (!webview) {
      return 'webview missing'
    }
    try {
      return (await webview.executeJavaScript(
        'document.querySelector("#s")?.textContent ?? "status missing"'
      )) as string
    } catch {
      return 'guest lost'
    }
  }, browserTabId)
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  )
}

async function clickBrowserLink(
  page: Parameters<typeof getActiveWorktreeId>[0],
  browserTabId: string,
  selector: string,
  options: {
    modifiers?: ('meta' | 'control' | 'shift')[]
    button?: 'left' | 'middle' | 'right'
    frameSelector?: string
  } = {}
): Promise<void> {
  await page.evaluate(
    async ({ targetBrowserTabId, targetSelector, inputModifiers, button, frameSelector }) => {
      const slotSelector = `[data-browser-overlay-tab-id="${targetBrowserTabId}"]`
      const probe = `(() => {
        const frame = ${JSON.stringify(frameSelector)}
          ? document.querySelector(${JSON.stringify(frameSelector)})
          : null
        const root = frame?.contentDocument ?? document
        const link = root.querySelector(${JSON.stringify(targetSelector)})?.getBoundingClientRect()
        if (!link) return null
        const box = frame?.getBoundingClientRect()
        return {
          x: (box?.left ?? 0) + link.left + link.width / 2,
          y: (box?.top ?? 0) + link.top + link.height / 2
        }
      })()`
      let target: { webview: Electron.WebviewTag; point: { x: number; y: number } } | undefined
      const deadline = Date.now() + 5000
      while (!target && Date.now() < deadline) {
        const webview = document
          .querySelector(slotSelector)
          ?.querySelector<Electron.WebviewTag>('webview')
        if (webview) {
          try {
            const point: { x: number; y: number } | null = await webview.executeJavaScript(probe)
            if (point) {
              target = { webview, point }
              break
            }
          } catch {
            // Extension preparation can leave the element present before its guest is ready.
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      if (!target) {
        throw new Error(`Missing browser link ${targetSelector} in tab ${targetBrowserTabId}`)
      }
      const { webview, point } = target
      const holdShift = inputModifiers.includes('shift')
      if (holdShift) {
        await webview.sendInputEvent({ type: 'keyDown', keyCode: 'Shift', modifiers: ['shift'] })
      }
      try {
        await webview.sendInputEvent({ type: 'mouseMove', modifiers: inputModifiers, ...point })
        await webview.sendInputEvent({
          type: 'mouseDown',
          button,
          clickCount: 1,
          modifiers: inputModifiers,
          ...point
        })
        await webview.sendInputEvent({
          type: 'mouseUp',
          button,
          clickCount: 1,
          modifiers: inputModifiers,
          ...point
        })
      } finally {
        if (holdShift) {
          await webview.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' })
        }
      }
    },
    {
      targetBrowserTabId: browserTabId,
      targetSelector: selector,
      inputModifiers: options.modifiers ?? [],
      button: options.button ?? 'left',
      frameSelector: options.frameSelector ?? null
    }
  )
}

async function waitForTabIdByExactTitle(
  page: Parameters<typeof getActiveWorktreeId>[0],
  title: string
): Promise<string> {
  const resolveTabId = (): Promise<string | null> =>
    page.locator('[data-tab-id]').evaluateAll((tabs, exactTitle) => {
      const tab = tabs.find((candidate) => candidate.textContent?.trim() === exactTitle)
      return tab?.getAttribute('data-tab-id') ?? null
    }, title)
  await expect.poll(resolveTabId, { timeout: 10_000 }).not.toBeNull()
  return (await resolveTabId()) as string
}

async function expectBrowserTabActive(
  page: Parameters<typeof getActiveWorktreeId>[0],
  title: string
): Promise<void> {
  const tabId = await waitForTabIdByExactTitle(page, title)
  await expect(page.locator(`[data-browser-overlay-tab-id="${tabId}"]`)).toHaveCSS('opacity', '1')
}

async function expectBrowserTabOpenedInBackground(
  page: Parameters<typeof getActiveWorktreeId>[0],
  sourceTabId: string,
  title: string
): Promise<void> {
  const openedTabId = await waitForTabIdByExactTitle(page, title)
  await expect(page.locator(`[data-browser-overlay-tab-id="${sourceTabId}"]`)).toHaveCSS(
    'opacity',
    '1'
  )
  await expect(page.locator(`[data-browser-overlay-tab-id="${openedTabId}"]`)).toHaveCSS(
    'opacity',
    '0'
  )
}

async function readBrowserInputValue(
  page: Parameters<typeof getActiveWorktreeId>[0],
  browserTabId: string
): Promise<string | null> {
  return page.evaluate(async (targetBrowserTabId) => {
    const slot = [...document.querySelectorAll('[data-browser-overlay-tab-id]')].find(
      (candidate) => candidate.getAttribute('data-browser-overlay-tab-id') === targetBrowserTabId
    )
    const webview = slot?.querySelector('webview') as Electron.WebviewTag | null
    if (!webview) {
      return null
    }
    try {
      return await webview.executeJavaScript('document.querySelector("#q")?.value ?? null')
    } catch {
      return null
    }
  }, browserTabId)
}

async function writeBrowserInputValue(
  page: Parameters<typeof getActiveWorktreeId>[0],
  browserTabId: string,
  value: string
): Promise<void> {
  await expect
    .poll(async () => readBrowserInputValue(page, browserTabId), { timeout: 5_000 })
    .not.toBeNull()

  await page.evaluate(
    async ({ targetBrowserTabId, nextValue }) => {
      const slot = [...document.querySelectorAll('[data-browser-overlay-tab-id]')].find(
        (candidate) => candidate.getAttribute('data-browser-overlay-tab-id') === targetBrowserTabId
      )
      const webview = slot?.querySelector('webview') as Electron.WebviewTag | null
      if (!webview) {
        throw new Error(`Missing webview for browser tab ${targetBrowserTabId}`)
      }
      await webview.executeJavaScript(
        `document.querySelector("#q").value = ${JSON.stringify(nextValue)}`
      )
    },
    { targetBrowserTabId: browserTabId, nextValue: value }
  )

  await expect
    .poll(async () => readBrowserInputValue(page, browserTabId), { timeout: 5_000 })
    .toBe(value)
}

test.describe('Browser Tab', () => {
  test.beforeEach(async ({ quirkyPage }) => {
    await waitForSessionReady(quirkyPage)
    await waitForActiveWorktree(quirkyPage)
    await ensureTerminalVisible(quirkyPage)
  })

  test('browser webview form state survives switching between browser tabs', async ({
    quirkyPage
  }) => {
    const formServer = await startBrowserFormServer()
    try {
      const worktreeId = (await getActiveWorktreeId(quirkyPage))!
      const firstTab = await createBrowserTab(
        quirkyPage,
        worktreeId,
        formServer.url('First search'),
        'First Form'
      )
      expect(firstTab?.id).toBeTruthy()
      await writeBrowserInputValue(quirkyPage, firstTab!.id, 'first typed value')

      const secondTab = await createBrowserTab(
        quirkyPage,
        worktreeId,
        formServer.url('Second search'),
        'Second Form'
      )
      expect(secondTab?.id).toBeTruthy()
      await writeBrowserInputValue(quirkyPage, secondTab!.id, 'second typed value')

      // Why: switching browser tabs used to unmount and reparent the inactive
      // Electron webview, which recreated the guest document and erased form DOM.
      await switchToBrowserTab(quirkyPage, worktreeId, firstTab!.id)
      await expect
        .poll(async () => readBrowserInputValue(quirkyPage, firstTab!.id), { timeout: 5_000 })
        .toBe('first typed value')

      await switchToBrowserTab(quirkyPage, worktreeId, secondTab!.id)
      await expect
        .poll(async () => readBrowserInputValue(quirkyPage, secondTab!.id), { timeout: 5_000 })
        .toBe('second typed value')
    } finally {
      await formServer.close()
    }
  })

  test('browser page reload restores the configured 100% zoom', async ({ quirkyPage }) => {
    const formServer = await startBrowserFormServer()
    try {
      const worktreeId = (await getActiveWorktreeId(quirkyPage))!
      const browserTab = await createBrowserTab(
        quirkyPage,
        worktreeId,
        formServer.url('Zoom reload'),
        'Zoom Reload'
      )
      expect(browserTab?.id).toBeTruthy()
      await expect
        .poll(async () => readBrowserInputValue(quirkyPage, browserTab!.id), { timeout: 5_000 })
        .not.toBeNull()

      const zoomLevels = await quirkyPage.evaluate(async (browserTabId) => {
        const slot = document.querySelector(`[data-browser-overlay-tab-id="${browserTabId}"]`)
        const webview = slot?.querySelector('webview') as Electron.WebviewTag | null
        if (!webview) {
          throw new Error(`Missing webview for browser tab ${browserTabId}`)
        }

        const levels = [webview.getZoomLevel()]
        webview.setZoomLevel(0.5)
        for (let reload = 0; reload < 3; reload += 1) {
          await new Promise<void>((resolve) => {
            webview.addEventListener('dom-ready', () => resolve(), { once: true })
            if (reload === 1) {
              webview.reloadIgnoringCache()
            } else {
              webview.reload()
            }
          })
          levels.push(webview.getZoomLevel())
        }
        return levels
      }, browserTab!.id)

      expect(zoomLevels).toEqual([0, 0, 0, 0])
    } finally {
      await formServer.close()
    }
  })

  test('Cmd/Ctrl+0 resets a zoomed browser page to 100%', async ({ quirkyPage }) => {
    const formServer = await startBrowserFormServer()
    try {
      const worktreeId = (await getActiveWorktreeId(quirkyPage))!
      const browserTab = await createBrowserTab(
        quirkyPage,
        worktreeId,
        formServer.url('Zoom reset'),
        'Zoom Reset'
      )
      expect(browserTab?.id).toBeTruthy()
      await expect
        .poll(async () => readBrowserInputValue(quirkyPage, browserTab!.id), { timeout: 5_000 })
        .not.toBeNull()

      await quirkyPage.evaluate(
        async ({ browserTabId, browserPageId, modifier }) => {
          const slot = document.querySelector(`[data-browser-overlay-tab-id="${browserTabId}"]`)
          const webview = slot?.querySelector('webview') as Electron.WebviewTag | null
          if (!webview) {
            throw new Error(`Missing webview for browser tab ${browserTabId}`)
          }
          window.dispatchEvent(
            new CustomEvent('quirky:browser-page-zoom', {
              detail: { browserPageId, direction: 'in' }
            })
          )
          await webview.sendInputEvent({ type: 'keyDown', keyCode: '0', modifiers: [modifier] })
          await webview.sendInputEvent({ type: 'keyUp', keyCode: '0', modifiers: [modifier] })
        },
        {
          browserTabId: browserTab!.id,
          browserPageId: browserTab!.pageId ?? browserTab!.id,
          modifier: process.platform === 'darwin' ? 'meta' : 'control'
        }
      )
      await expect
        .poll(() =>
          quirkyPage.evaluate((browserTabId) => {
            const slot = document.querySelector(`[data-browser-overlay-tab-id="${browserTabId}"]`)
            return (slot?.querySelector('webview') as Electron.WebviewTag | null)?.getZoomLevel()
          }, browserTab!.id)
        )
        .toBe(0)
    } finally {
      await formServer.close()
    }
  })

  test('reloading one browser tab does not adopt another tab zoom', async ({ quirkyPage }) => {
    const [formServerA, formServerB] = await Promise.all([
      startBrowserFormServer(),
      startBrowserFormServer('localhost')
    ])
    try {
      const worktreeId = (await getActiveWorktreeId(quirkyPage))!
      const tabA = await createBrowserTab(
        quirkyPage,
        worktreeId,
        formServerA.url('Zoom A'),
        'Zoom A'
      )
      const tabB = await createBrowserTab(
        quirkyPage,
        worktreeId,
        formServerB.url('Zoom B'),
        'Zoom B'
      )
      expect(tabA?.id).toBeTruthy()
      expect(tabB?.id).toBeTruthy()
      for (const tab of [tabA, tabB]) {
        await expect
          .poll(async () => readBrowserInputValue(quirkyPage, tab!.id), { timeout: 5_000 })
          .not.toBeNull()
      }

      const levels = await quirkyPage.evaluate(
        async ({ tabAId, tabBId, pageBId }) => {
          const webviewFor = (id: string): Electron.WebviewTag => {
            const slot = document.querySelector(`[data-browser-overlay-tab-id="${id}"]`)
            const webview = slot?.querySelector('webview') as Electron.WebviewTag | null
            if (!webview) {
              throw new Error(`Missing webview for browser tab ${id}`)
            }
            return webview
          }
          const webviewA = webviewFor(tabAId)
          const webviewB = webviewFor(tabBId)

          // Zoom only tab B through the real renderer zoom path (also writes the shared setting).
          for (let step = 0; step < 2; step += 1) {
            window.dispatchEvent(
              new CustomEvent('quirky:browser-page-zoom', {
                detail: { browserPageId: pageBId, direction: 'in' }
              })
            )
            await new Promise((resolve) => setTimeout(resolve, 100))
          }
          const zoomedB = webviewB.getZoomLevel()
          const untouchedA = webviewA.getZoomLevel()

          await new Promise<void>((resolve) => {
            webviewA.addEventListener('dom-ready', () => resolve(), { once: true })
            webviewA.reload()
          })

          return { zoomedB, untouchedA, reloadedA: webviewA.getZoomLevel() }
        },
        { tabAId: tabA!.id, tabBId: tabB!.id, pageBId: tabB!.pageId ?? tabB!.id }
      )

      expect(levels.zoomedB).toBeGreaterThan(0)
      expect(levels.untouchedA).toBe(0)
      // Regression: reasserting the shared default would drag tab A to tab B's zoom.
      expect(levels.reloadedA).toBe(0)
    } finally {
      await Promise.all([formServerA.close(), formServerB.close()])
    }
  })

  test('new-tab link gestures follow Chrome foreground and background behavior', async ({
    electronApp,
    quirkyPage
  }) => {
    const linkServer = await startBrowserLinkServer()
    try {
      const worktreeId = (await getActiveWorktreeId(quirkyPage))!
      const sourceTab = await createBrowserTab(
        quirkyPage,
        worktreeId,
        linkServer.sourceUrl,
        'Source page'
      )
      expect(sourceTab?.id).toBeTruthy()

      const baseWindowCount = await electronApp.evaluate(
        ({ BaseWindow }) => BaseWindow.getAllWindows().length
      )
      // A plain main-frame target=_blank click must not navigate the source tab away.
      const sourceTabLocator = quirkyPage.locator(`[data-tab-id="${sourceTab!.id}"]`)
      await clickBrowserLink(quirkyPage, sourceTab!.id, '#blank-link')
      await expectBrowserTabActive(quirkyPage, 'Blank target destination')
      await expect(sourceTabLocator).toContainText('Source page')
      await switchToBrowserTab(quirkyPage, worktreeId, sourceTab!.id)

      // Context-menu links keep the source visible until the new tab is selected.
      await clickBrowserLink(quirkyPage, sourceTab!.id, '#external-link', { button: 'right' })
      await quirkyPage
        .getByRole('menuitem', { name: 'Open Link In Quirky Browser', exact: true })
        .click()
      await expectBrowserTabOpenedInBackground(quirkyPage, sourceTab!.id, 'Linked destination')
      await clickBrowserLink(quirkyPage, sourceTab!.id, '#frame-link', {
        frameSelector: '#link-frame'
      })
      await expectBrowserTabActive(quirkyPage, 'Frame destination')
      await switchToBrowserTab(quirkyPage, worktreeId, sourceTab!.id)

      await clickBrowserLink(quirkyPage, sourceTab!.id, '#frame-modifier-link', {
        frameSelector: '#link-frame',
        modifiers: process.platform === 'darwin' ? ['meta'] : ['control']
      })
      await expectBrowserTabOpenedInBackground(
        quirkyPage,
        sourceTab!.id,
        'Frame modifier destination'
      )
      await clickBrowserLink(quirkyPage, sourceTab!.id, '#frame-middle-link', {
        button: 'middle',
        frameSelector: '#link-frame'
      })
      await expectBrowserTabOpenedInBackground(
        quirkyPage,
        sourceTab!.id,
        'Frame middle destination'
      )

      await clickBrowserLink(quirkyPage, sourceTab!.id, '#modifier-link', {
        modifiers: process.platform === 'darwin' ? ['meta'] : ['control']
      })
      await expectBrowserTabOpenedInBackground(quirkyPage, sourceTab!.id, 'Modifier destination')

      await clickBrowserLink(quirkyPage, sourceTab!.id, '#frame-shift-middle-link', {
        button: 'middle',
        modifiers: ['shift'],
        frameSelector: '#link-frame'
      })
      await expectBrowserTabActive(quirkyPage, 'Frame shift middle destination')
      await switchToBrowserTab(quirkyPage, worktreeId, sourceTab!.id)

      const tabCountBeforeCancelledClick = await quirkyPage.locator('[data-tab-id]').count()
      await clickBrowserLink(quirkyPage, sourceTab!.id, '#cancelled-link')
      await expect(
        quirkyPage.locator('[data-tab-id]').filter({ hasText: 'Click handled in page' })
      ).toBeVisible({ timeout: 10_000 })
      await expect(quirkyPage.locator('[data-tab-id]')).toHaveCount(tabCountBeforeCancelledClick)

      await clickBrowserLink(quirkyPage, sourceTab!.id, '#middle-link', { button: 'middle' })
      await expectBrowserTabOpenedInBackground(
        quirkyPage,
        sourceTab!.id,
        'Middle-click destination'
      )
      await expect
        .poll(() => electronApp.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length), {
          timeout: 5_000
        })
        .toBe(baseWindowCount)
    } finally {
      await linkServer.close()
    }
  })

  test('a page-opened browser tab can close itself without breaking tab switching', async ({
    quirkyPage
  }) => {
    const closeServer = await startBrowserWindowCloseServer()
    try {
      const worktreeId = (await getActiveWorktreeId(quirkyPage))!
      const neighboringTab = await createBrowserTab(
        quirkyPage,
        worktreeId,
        'about:blank',
        'Neighboring tab'
      )
      const sourceTab = await createBrowserTab(
        quirkyPage,
        worktreeId,
        closeServer.sourceUrl,
        'Close link source'
      )
      expect(neighboringTab?.id).toBeTruthy()
      expect(sourceTab?.id).toBeTruthy()

      await clickBrowserLink(quirkyPage, sourceTab!.id, '#window-close-link')
      let closeTabId: string | null = null
      await expect
        .poll(async () => {
          const tabs = await getBrowserTabs(quirkyPage, worktreeId)
          closeTabId = tabs.find((tab) => tab.url === closeServer.url)?.id ?? null
          return closeTabId
        })
        .not.toBeNull()
      await clickBrowserLink(quirkyPage, closeTabId!, '#attempt-close')
      await expect
        .poll(async () =>
          (await getBrowserTabs(quirkyPage, worktreeId)).some((tab) => tab.id === closeTabId)
        )
        .toBe(false)

      await quirkyPage.locator(`[data-tab-id="${neighboringTab!.id}"]`).click()
      await expect
        .poll(async () => getActiveTabType(quirkyPage), { timeout: 5_000 })
        .toBe('browser')
    } finally {
      await closeServer.close()
    }
  })

  test('a pinned browser tab blocks window.close and remains usable', async ({ quirkyPage }) => {
    const closeServer = await startBrowserWindowCloseServer()
    try {
      const worktreeId = (await getActiveWorktreeId(quirkyPage))!
      const directTab = await createBrowserTab(
        quirkyPage,
        worktreeId,
        closeServer.url,
        'Direct close tab'
      )
      expect(directTab?.id).toBeTruthy()
      const tab = quirkyPage.locator(`[data-tab-id="${directTab!.id}"]`)
      await tab.click({ button: 'right' })
      await quirkyPage.getByRole('menuitem', { name: 'Pin Tab', exact: true }).click()
      await clickBrowserLink(quirkyPage, directTab!.id, '#attempt-close')

      await expect
        .poll(() => readBrowserWindowCloseStatus(quirkyPage, directTab!.id), { timeout: 5_000 })
        .toContain('window.close() was blocked')

      await expect
        .poll(
          () =>
            quirkyPage.evaluate(async (targetBrowserTabId) => {
              const slot = document.querySelector(
                `[data-browser-overlay-tab-id="${targetBrowserTabId}"]`
              )
              const webview = slot?.querySelector('webview') as Electron.WebviewTag | null
              if (!webview) {
                return 'webview missing'
              }
              try {
                return (await webview.executeJavaScript(`(() => {
                  window.close = () => 'replacement-called'
                  return window.close() === 'replacement-called' ? 'replacement-called' : 'blocked'
                })()`)) as string
              } catch {
                return 'guest unavailable'
              }
            }, directTab!.id),
          { timeout: 5_000 }
        )
        .toBe('blocked')
    } finally {
      await closeServer.close()
    }
  })
})
