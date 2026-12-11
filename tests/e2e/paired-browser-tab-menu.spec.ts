import { writeFile } from 'node:fs/promises'
import type { ForwardedUrlOpenRequest } from '../../src/shared/forwarded-url-open'
import type { PortForwardEntry } from '../../src/shared/ssh-types'
import {
  selectPairedWorktreeGroup,
  waitForPairedWorktreeId
} from './helpers/client-hosted-browser-fixture'
import type { ElectronTestDriver } from './helpers/electron-without-focus-emulation'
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
  const host = await launchHeadlessPairedRuntimeHost({ loopbackOnly: true })
  try {
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    await host.client.call('terminal.create', {
      worktree: `path:${testRepoPath}`,
      title: 'Tab menu fixture'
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
      // Inactive scratch rows exercise real tab chrome without mounting or navigating these pages.
      const tabs = await page.evaluate(
        ({ environmentId, worktreeId, externalUrl, remoteUrl }) => {
          const state = window.__store?.getState()
          if (!state) {
            throw new Error('Paired workspace store is unavailable')
          }
          const options = { activate: false, browserRuntimeEnvironmentId: environmentId }
          const remote = state.createBrowserTab(
            worktreeId,
            'http://localhost:4545/sibling',
            options
          )
          const selected = state.createBrowserPage(remote.id, remoteUrl, {
            browserRuntimeEnvironmentId: environmentId
          })
          const external = state.createBrowserTab(worktreeId, externalUrl, options)
          const scheme = state.createBrowserTab(worktreeId, 'file:///never-open-this', options)
          if (!selected) {
            throw new Error('Scratch browser tab has no selected page')
          }
          state.setRemoteBrowserPageHandle(selected.id, {
            environmentId,
            remotePageId: 'only-selected-page',
            placement: { kind: 'server' }
          })
          return {
            remote: remote.id,
            pageId: selected.id,
            external: external.id,
            scheme: scheme.id
          }
        },
        { environmentId, worktreeId, externalUrl, remoteUrl }
      )
      const item = page.getByRole('menuitem', { name: 'Open In Browser', exact: true })
      const tab = (id: string) => page.locator(`[data-tab-id="${id}"]`)
      const openMenu = async (id: string) => {
        await expect(tab(id)).toBeVisible()
        await expect(tab(id)).toHaveAttribute('data-active', 'false')
        await tab(id).dispatchEvent('contextmenu', { button: 2, clientX: 380, clientY: 90 })
        await expect(item).toBeVisible()
      }
      const select = async (id: string) => {
        await openMenu(id)
        await item.dispatchEvent('click')
        await expect(item).toBeHidden()
        await expect(tab(id)).toHaveAttribute('data-active', 'false')
      }
      await openMenu(tabs.remote)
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
      await select(tabs.remote)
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
      await select(tabs.remote)
      await expect(page.getByText(/Couldn't forward port 4567/)).toBeVisible()
      expect((await readOpenProbe(app)).forwarded).toHaveLength(2)

      const reads = (await readOpenProbe(app)).reads
      for (const environment of ['other-pairing', environmentId, null]) {
        await page.evaluate(
          ({ environment, environmentId, pageId }) => {
            const state = window.__store!.getState()
            if (!environment) {
              state.removeRemoteBrowserPageHandle(pageId)
            } else {
              state.setRemoteBrowserPageHandle(pageId, {
                environmentId: environment,
                remotePageId: 'only-selected-page',
                ...(environment === environmentId ? { restoredFromSession: true } : {})
              })
            }
          },
          { environment, environmentId, pageId: tabs.pageId }
        )
        await select(tabs.remote)
        expect((await readOpenProbe(app)).reads).toBe(reads)
      }
      await openMenu(tabs.remote)
      await page.evaluate(
        ({ id, externalUrl, environmentId }) => {
          window.__store?.getState().createBrowserPage(id, externalUrl, {
            browserRuntimeEnvironmentId: environmentId
          })
        },
        { id: tabs.remote, externalUrl: 'https://example.invalid/replacement', environmentId }
      )
      await item.dispatchEvent('click')
      await expect(item).toBeHidden()
      await select(tabs.external)
      await expect.poll(async () => (await readOpenProbe(app)).direct).toEqual([externalUrl])
      await openMenu(tabs.scheme)
      await expect(item).toBeDisabled()
      expect(await readOpenProbe(app)).toMatchObject({
        direct: [externalUrl],
        mutations: [],
        reads
      })
      await expect(page.locator('webview')).toHaveCount(0)
    } finally {
      await client.dispose()
    }
  } finally {
    await host.dispose()
  }
})
