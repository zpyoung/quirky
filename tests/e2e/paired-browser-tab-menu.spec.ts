import { writeFile } from 'node:fs/promises'
import type { ForwardedUrlOpenRequest } from '../../src/shared/forwarded-url-open'
import type { PortForwardEntry } from '../../src/shared/ssh-types'
import {
  findMirroredBrowserPage,
  selectPairedWorktreeGroup,
  waitForPairedWorktreeId
} from './helpers/client-hosted-browser-fixture'
import {
  launchElectronMainOnly,
  type ElectronTestDriver
} from './helpers/electron-without-focus-emulation'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import { assertOnlyLoopbackListeners } from './helpers/paired-browser-dialog-viewer'
import { launchPairedElectronClientWithoutFocusEmulation } from './helpers/paired-electron-client'
import { expect, test } from './helpers/quirky-app'

type OpenProbe = {
  forwards: PortForwardEntry[]
  forwarded: ForwardedUrlOpenRequest[]
  direct: string[]
  mutations: string[]
  rejectForward: boolean
  reads: number
}
type MainProbe = typeof globalThis & { tabMenuOpenProbe?: OpenProbe }

async function installOpenProbe(app: ElectronTestDriver, forwards: PortForwardEntry[]) {
  await app.evaluate(({ ipcMain, shell }, rows) => {
    const probe: OpenProbe = {
      forwards: rows,
      forwarded: [],
      direct: [],
      mutations: [],
      rejectForward: false,
      reads: 0
    }
    // SAFETY: this property belongs to this isolated main process's probe.
    ;(globalThis as MainProbe).tabMenuOpenProbe = probe
    shell.openExternal = async (url) => {
      probe.direct.push(url)
    }
    ipcMain.removeHandler('runtimeEnvironments:listPortForwards')
    ipcMain.handle('runtimeEnvironments:listPortForwards', () => {
      probe.reads++
      return probe.forwards
    })
    ipcMain.removeHandler('shell:openForwardedUrl')
    ipcMain.handle('shell:openForwardedUrl', (_event, request: ForwardedUrlOpenRequest) => {
      probe.forwarded.push(request)
      return probe.rejectForward
        ? { opened: false }
        : { opened: true, url: request.url, movedToIpv4: false }
    })
    for (const channel of [
      'runtimeEnvironments:ensurePortForward',
      'runtimeEnvironments:addPortForward',
      'runtimeEnvironments:updatePortForward',
      'ssh:ensurePortForward',
      'ssh:addPortForward',
      'ssh:updatePortForward'
    ]) {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => {
        probe.mutations.push(channel)
        throw new Error('The tab menu must not mutate forwards')
      })
    }
  }, forwards)
}

async function readOpenProbe(app: ElectronTestDriver): Promise<OpenProbe> {
  return app.evaluate(() => {
    // SAFETY: installOpenProbe is the only writer in this isolated process.
    const probe = (globalThis as MainProbe).tabMenuOpenProbe
    if (!probe) {
      throw new Error('Missing main-process browser open probe')
    }
    return probe
  })
}

test('tab menu opens only the clicked page and an admitted paired localhost mapping', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(180_000)
  const host = await launchHeadlessPairedRuntimeHost({
    launch: launchElectronMainOnly,
    loopbackOnly: true
  })
  try {
    assertOnlyLoopbackListeners(host.app.process().pid)
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    const worktree = `path:${testRepoPath}`
    await host.client.call('terminal.create', { worktree, title: 'Tab menu fixture' })
    const {
      result: { browserPageId }
    } = await host.client.call<{ browserPageId: string }>('browser.tabCreate', {
      worktree,
      url: 'about:blank',
      activate: false,
      placement: { kind: 'server' }
    })
    const client = await launchPairedElectronClientWithoutFocusEmulation(
      host.offer,
      testInfo,
      'Browser tab menu',
      {
        QUIRKY_E2E_RUNTIME_LOOPBACK_ONLY: '1'
      }
    )
    try {
      assertOnlyLoopbackListeners(client.app.process().pid)
      const { app, page, environmentId } = client
      const worktreeId = await waitForPairedWorktreeId(page, testRepoPath)
      await selectPairedWorktreeGroup(page, environmentId, worktreeId)
      const externalUrl = 'https://example.invalid/page'
      const remoteUrl = 'https://localhost:4567/precise?mode=preview#ready'
      const exactForward = {
        id: 'exact',
        connectionId: environmentId,
        localPort: 5678,
        remoteHost: 'localhost',
        remotePort: 4567
      }
      const foreignForward = {
        ...exactForward,
        id: 'foreign',
        localPort: 5679,
        connectionId: 'other-pairing'
      }
      const wrongHostForward = {
        ...exactForward,
        id: 'wrong-host',
        localPort: 5680,
        remoteHost: '127.0.0.1'
      }
      await installOpenProbe(app, [foreignForward, wrongHostForward, exactForward])
      await expect
        .poll(() => findMirroredBrowserPage(page, worktreeId, 'about:blank'))
        .toMatchObject({
          remotePageId: browserPageId,
          visibleTabId: expect.any(String)
        })
      const mirrored = await findMirroredBrowserPage(page, worktreeId, 'about:blank')
      if (!mirrored) {
        throw new Error('The runtime-owned scratch tab disappeared')
      }
      const { localPageId: pageId, workspaceId } = mirrored
      const guestId = await host.app.evaluate(({ BrowserWindow, webContents }) => {
        const guest = BrowserWindow.getAllWindows().find(
          (window) => !window.isVisible() && window.webContents.getURL() === 'about:blank'
        )?.webContents
        if (!guest || webContents.fromId(guest.id) !== guest) {
          throw new Error('Missing the hidden offscreen owner of the scratch tab')
        }
        // Serve every HTTPS request in-process; the fixture never calls Electron net.fetch.
        guest.session.protocol.handle(
          'https',
          () =>
            new Response('<title>Inert tab menu fixture</title>', {
              headers: {
                'content-type': 'text/html',
                'content-security-policy': "default-src 'none'",
                'x-dns-prefetch-control': 'off'
              }
            })
        )
        return guest.id
      })
      const setMenuUrl = async (url: string) => {
        await host.app.evaluate(
          async ({ webContents }, { guestId, url }) => {
            const guest = webContents.fromId(guestId)
            if (!guest) {
              throw new Error('The exact offscreen tab was lost')
            }
            await guest.loadURL(url)
          },
          { guestId, url }
        )
        await expect
          .poll(() => findMirroredBrowserPage(page, worktreeId, url))
          .toMatchObject({
            localPageId: pageId,
            remotePageId: browserPageId,
            url
          })
      }
      await setMenuUrl(remoteUrl)
      const item = page.getByRole('menuitem', { name: 'Open In Browser', exact: true })
      const tab = (id: string) => page.locator(`[data-tab-id="${id}"]`)
      const openMenu = async (id: string) => {
        await expect(tab(id)).toBeVisible()
        await expect(tab(id)).toHaveAttribute('data-active', 'false')
        await tab(id).dispatchEvent('contextmenu', { button: 2, clientX: 380, clientY: 90 })
        await expect(item).toBeVisible()
        await expect(item).toBeEnabled()
      }
      const select = async (id: string) => {
        await openMenu(id)
        await item.dispatchEvent('click')
        await expect(item).toBeHidden()
        await expect(tab(id)).toHaveAttribute('data-active', 'false')
      }
      await openMenu(workspaceId)
      const cdp = await page.context().newCDPSession(page)
      try {
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
        await writeFile(
          testInfo.outputPath('paired-browser-tab-menu.png'),
          Buffer.from(data, 'base64')
        )
      } finally {
        await cdp.detach()
      }
      await item.dispatchEvent('click')
      await expect(item).toBeHidden()
      await expect
        .poll(async () => (await readOpenProbe(app)).forwarded)
        .toEqual([
          {
            url: 'https://localhost:5678/precise?mode=preview#ready',
            forwardKind: 'paired',
            connectionId: environmentId,
            forwardId: exactForward.id,
            localPort: exactForward.localPort,
            remoteHost: exactForward.remoteHost,
            remotePort: exactForward.remotePort
          }
        ])

      await app.evaluate(() => {
        // SAFETY: installOpenProbe populated this isolated process before opening the menu.
        const probe = (globalThis as MainProbe).tabMenuOpenProbe
        if (probe) {
          probe.rejectForward = true
        }
      })
      await select(workspaceId)
      await expect(
        page.getByText("Couldn't open localhost:5678 in your default browser.")
      ).toBeVisible()
      await app.evaluate(
        (_electron, rows) => {
          // SAFETY: installOpenProbe populated this isolated process before opening the menu.
          const probe = (globalThis as MainProbe).tabMenuOpenProbe
          if (probe) {
            probe.forwards = rows
          }
        },
        [foreignForward, wrongHostForward]
      )
      await select(workspaceId)
      await expect(page.getByText(/Couldn't forward port 4567/)).toBeVisible()
      expect((await readOpenProbe(app)).forwarded).toHaveLength(2)

      await openMenu(workspaceId)
      await setMenuUrl('https://example.invalid/replacement')
      await item.dispatchEvent('click')
      await expect(item).toBeHidden()
      await setMenuUrl(remoteUrl)
      const reads = (await readOpenProbe(app)).reads
      for (const environment of ['other-pairing', environmentId, null]) {
        await page.evaluate(
          ({ environment, environmentId, pageId, browserPageId, workspaceId }) => {
            const state = window.__store!.getState()
            if (!environment) {
              state.removeRemoteBrowserPageHandle(pageId)
            } else {
              state.setRemoteBrowserPageHandle(pageId, {
                environmentId: environment,
                remotePageId: browserPageId,
                ...(environment === environmentId ? { restoredFromSession: true } : {})
              })
            }
            const target = document.querySelector(`[data-tab-id="${workspaceId}"]`)
            if (!target) {
              throw new Error('The refused page is not represented in the real tab strip')
            }
            target.dispatchEvent(
              new MouseEvent('contextmenu', { bubbles: true, button: 2, clientX: 380, clientY: 90 })
            )
          },
          { environment, environmentId, pageId, browserPageId, workspaceId }
        )
        await expect(item).toBeEnabled()
        await item.dispatchEvent('click')
        await expect(item).toBeHidden()
        expect((await readOpenProbe(app)).reads).toBe(reads)
      }
      await setMenuUrl(externalUrl)
      await select(workspaceId)
      await expect.poll(async () => (await readOpenProbe(app)).direct).toEqual([externalUrl])
      await setMenuUrl('about:blank')
      await tab(workspaceId).dispatchEvent('contextmenu', { button: 2, clientX: 380, clientY: 90 })
      await expect(item).toBeDisabled()
      expect(await readOpenProbe(app)).toMatchObject({
        direct: [externalUrl],
        mutations: [],
        reads
      })
      await expect(page.locator('webview')).toHaveCount(0)
      expect(
        await host.app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().map((window) => ({
            visible: window.isVisible(),
            url: window.webContents.getURL()
          }))
        )
      ).toEqual([{ visible: false, url: 'about:blank' }])
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some((window) => window.isVisible() || window.isFocused())
        )
      ).toBe(false)
    } finally {
      await client.dispose()
    }
  } finally {
    await host.dispose()
  }
})
