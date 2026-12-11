import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ElectronApplication, Page, TestInfo } from '@stablyai/playwright-test'
import { expect, test } from './helpers/quirky-app'
import { launchHeadlessPairedRuntimeHost } from './helpers/headless-paired-runtime-host'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient,
  launchPairedElectronClientWithoutFocusEmulation,
  type PairedElectronClient,
  type RuntimeDesktopPairingOffer
} from './helpers/paired-electron-client'
import { ensureTerminalVisible, waitForActiveWorktree, waitForSessionReady } from './helpers/store'
import { assertOnlyLoopbackListeners } from './helpers/paired-browser-dialog-viewer'
import { forwardRendererConsole } from './helpers/renderer-console-forwarding'
import type { ElectronTestDriver } from './helpers/electron-without-focus-emulation'
import { qualifyAdmittedBrowserProfileRefresh } from './helpers/admitted-browser-profile-refresh'
import { qualifyBlankBrowserAddressFocus } from './helpers/blank-browser-address-focus'
import { replaceDisarmedFrame, reportFromDraftFrame } from './helpers/paired-browser-draft-frame'

const loopbackRuntimeEnv = { QUIRKY_E2E_RUNTIME_LOOPBACK_ONLY: '1' }
test.use({ quirkyAppExtraEnv: loopbackRuntimeEnv })

type BrowserFixture = {
  close(): Promise<void>
  clientUrl: string
  serverUrl: string
}

type MirroredBrowserPage = {
  localPageId: string
  placementKind: 'client' | 'server' | null
  remotePageId: string
  workspaceId: string
}

async function startBrowserFixture(): Promise<BrowserFixture> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname === '/memory-guard.js') {
      response.writeHead(200, {
        'cache-control': 'no-store',
        'content-type': 'text/javascript; charset=utf-8'
      })
      response.end(`
        const armGuard = () => {
          window.onbeforeunload = (event) => {
            event.preventDefault()
            event.returnValue = ''
          }
        }
        const button = document.getElementById('arm-guard')
        if (button) button.addEventListener('click', armGuard)
        else armGuard()
      `)
      return
    }
    const memoryRoute = /^\/(memory-[a-z-]+)$/.exec(url.pathname)?.[1]
    const marker = memoryRoute
      ? `${memoryRoute}-marker`
      : url.pathname === '/server'
        ? 'server-hosted-marker'
        : 'client-hosted-marker'
    response.writeHead(200, {
      'cache-control': 'no-store',
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'none'; frame-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'",
      'x-dns-prefetch-control': 'off',
      ...(url.pathname === '/memory-first'
        ? { 'set-cookie': 'paired-memory-saver=kept; Path=/; HttpOnly' }
        : {})
    })
    response.end(`<!doctype html><html><head><title>${marker}</title></head><body>
      <h1 id="marker">${marker}</h1>
      <a href="${url.pathname === '/memory-first' ? '/memory-next' : '/next'}">next</a>
      ${
        url.pathname === '/memory-dirty' || url.pathname === '/memory-witness'
          ? '<iframe id="draft-frame" title="Draft frame"></iframe>'
          : ''
      }
      ${
        url.pathname === '/memory-guard'
          ? '<iframe title="Unload guard frame" src="/memory-guard-frame"></iframe>'
          : ''
      }
      ${
        url.pathname === '/memory-draft-frame'
          ? `<label><input id="draft" type="checkbox">Keep my draft</label>
             <button id="arm-guard">Enable unsaved warning</button>`
          : ''
      }
      ${
        url.pathname === '/memory-draft-frame' || url.pathname === '/memory-guard-frame'
          ? '<script defer src="/memory-guard.js"></script>'
          : ''
      }
    </body></html>`)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    close: () => closeServer(server),
    clientUrl: `${origin}/client`,
    serverUrl: `${origin}/server`
  }
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.closeAllConnections()
    server.close((error) => (error ? reject(error) : resolve()))
  })
}

async function findPairedWorktreeId(page: Page, repoPath: string): Promise<string> {
  const worktreeId = await expect
    .poll(
      () =>
        page.evaluate(
          (path) =>
            window.__store
              ?.getState()
              .allWorktrees()
              .find((worktree) => worktree.path === path)?.id ?? null,
          repoPath
        ),
      { timeout: 60_000, message: 'paired client never received the host worktree' }
    )
    .not.toBeNull()
    .then(() =>
      page.evaluate(
        (path) =>
          window.__store
            ?.getState()
            .allWorktrees()
            .find((worktree) => worktree.path === path)?.id ?? null,
        repoPath
      )
    )
  if (!worktreeId) {
    throw new Error('Paired worktree disappeared after discovery')
  }
  return worktreeId
}

async function selectPairedWorktree(
  page: Page,
  environmentId: string,
  worktreeId: string
): Promise<void> {
  await page.evaluate(
    ({ environmentId, worktreeId }) => {
      window.__store?.getState().setActiveWorktree(worktreeId, `runtime:${environmentId}`)
    },
    { environmentId, worktreeId }
  )
}

async function createProductBrowserPage(page: Page, url: string): Promise<void> {
  await page.evaluate(async (url) => {
    const state = window.__store?.getState()
    if (!state?.activeWorktreeId) {
      throw new Error('Paired client has no active worktree')
    }
    const groupId = state.activeGroupIdByWorktree[state.activeWorktreeId]
    if (!groupId) {
      throw new Error('Paired client has no active tab group')
    }
    state.setBrowserDefaultUrl(url)
    await state.openNewBrowserTabInActiveWorkspace(groupId)
  }, url)
}

async function findMirroredBrowserPage(
  page: Page,
  worktreeId: string,
  url: string
): Promise<MirroredBrowserPage | null> {
  return page.evaluate(
    ({ url, worktreeId }) => {
      const state = window.__store?.getState()
      for (const workspace of state?.browserTabsByWorktree[worktreeId] ?? []) {
        for (const browserPage of state?.browserPagesByWorkspace[workspace.id] ?? []) {
          if (!browserPage.url.startsWith(url)) {
            continue
          }
          const handle = state?.remoteBrowserPageHandlesByPageId[browserPage.id]
          return {
            localPageId: browserPage.id,
            placementKind: handle?.placement?.kind ?? null,
            remotePageId: handle?.remotePageId ?? browserPage.id,
            workspaceId: workspace.id
          }
        }
      }
      return null
    },
    { url, worktreeId }
  )
}

async function waitForMirroredBrowserPage(
  page: Page,
  worktreeId: string,
  url: string
): Promise<MirroredBrowserPage> {
  let mirrored: MirroredBrowserPage | null = null
  await expect
    .poll(
      async () => {
        mirrored = await findMirroredBrowserPage(page, worktreeId, url)
        return mirrored
      },
      {
        timeout: 20_000,
        message: `paired client never materialized ${url}`
      }
    )
    .not.toBeNull()
  if (!mirrored) {
    throw new Error(`Mirrored browser page disappeared for ${url}`)
  }
  return mirrored
}

async function focusMirroredBrowserPage(
  page: Page,
  worktreeId: string,
  browserPageId: string
): Promise<void> {
  await page.evaluate(
    ({ browserPageId, worktreeId }) => {
      window.__store?.getState().focusBrowserTabInWorktree(worktreeId, browserPageId, {
        surfacePane: true
      })
    },
    { browserPageId, worktreeId }
  )
}

async function readOwnedPageUrls(app: ElectronTestDriver, url: string): Promise<string[]> {
  return app.evaluate(
    ({ webContents }, prefix) =>
      webContents
        .getAllWebContents()
        .map((contents) => contents.getURL())
        .filter((candidate) => candidate.startsWith(prefix)),
    url
  )
}

async function readClientWebviewMarker(page: Page, url: string): Promise<string | null> {
  return page.evaluate(async (prefix) => {
    for (const candidate of document.querySelectorAll('webview')) {
      const webview = candidate as Electron.WebviewTag
      try {
        if (webview.getURL().startsWith(prefix)) {
          return (await webview.executeJavaScript(
            'document.querySelector("#marker")?.textContent ?? null'
          )) as string | null
        }
      } catch {
        // The guest may still be attaching.
      }
    }
    return null
  }, url)
}

async function callBrowserSnapshot(
  page: Page,
  environmentId: string,
  worktreeId: string,
  browserPageId: string
): Promise<string> {
  return page.evaluate(
    async ({ browserPageId, environmentId, worktreeId }) => {
      const response = await window.api.runtimeEnvironments.call({
        selector: environmentId,
        method: 'browser.snapshot',
        params: { page: browserPageId, worktree: `id:${worktreeId}` },
        timeoutMs: 15_000
      })
      if (!response.ok) {
        throw new Error(`${response.error.code}: ${response.error.message}`)
      }
      return (response.result as { snapshot: string }).snapshot
    },
    { browserPageId, environmentId, worktreeId }
  )
}

// Every hop between the runtime and the page's host must keep the URL guard and its diagnostics.
async function expectUrlGuardHolds(
  page: Page,
  environmentId: string,
  worktreeId: string,
  browserPageId: string,
  { pageUrl, otherUrl }: { pageUrl: string; otherUrl: string }
): Promise<void> {
  const focusExpecting = (expectUrl: string): Promise<unknown> =>
    page.evaluate(
      ({ browserPageId, environmentId, expectUrl, worktreeId }) =>
        window.api.runtimeEnvironments.call({
          selector: environmentId,
          method: 'browser.focus',
          params: {
            element: '#marker',
            expectUrl,
            page: browserPageId,
            worktree: `id:${worktreeId}`
          },
          timeoutMs: 15_000
        }),
      { browserPageId, environmentId, expectUrl, worktreeId }
    )
  expect(await focusExpecting(otherUrl)).toMatchObject({
    ok: false,
    error: {
      code: 'browser_expected_url_mismatch',
      data: {
        expectedUrl: otherUrl,
        actualUrl: pageUrl,
        browserPageId,
        mayHaveStarted: false
      }
    }
  })
  expect(await focusExpecting(pageUrl)).toMatchObject({
    ok: true,
    result: { browserPageId, checkedUrl: pageUrl }
  })
}

async function readRegisteredMemoryGuestId(
  page: Page,
  browserPageId: string,
  url: string
): Promise<number | null> {
  return page.evaluate(
    async ({ browserPageId, url }) => {
      const host = document.querySelector(
        `[data-browser-client-page-id="${CSS.escape(browserPageId)}"]:not([aria-hidden])`
      )
      const guest = host?.querySelector<Electron.WebviewTag>('webview')
      if (!guest) {
        return null
      }
      try {
        if (guest.getURL() !== url) {
          return null
        }
        const webContentsId = guest.getWebContentsId()
        return (await window.api.browser.isGuestRegistered({ browserPageId, webContentsId }))
          ? webContentsId
          : null
      } catch {
        return null
      }
    },
    { browserPageId, url }
  )
}

async function readMemoryGuest(app: ElectronTestDriver, url: string, id?: number) {
  return app.evaluate(
    async ({ webContents }, { url, id }) => {
      const guest =
        id === undefined
          ? webContents.getAllWebContents().find((candidate) => candidate.getURL() === url)
          : webContents.fromId(id)
      if (!guest || guest.getURL() !== url || guest.isLoading()) {
        return null
      }
      const history = guest.navigationHistory
      const entries = history.getAllEntries().map((entry) => entry.url)
      const index = history.getActiveIndex()
      const [cookie] = await guest.session.cookies.get({ url, name: 'paired-memory-saver' })
      return { id: guest.id, entries, index, cookie: cookie?.value }
    },
    { url, id }
  )
}

async function expectGuestFreed(
  app: ElectronTestDriver,
  webContentsId: number,
  pageName: string
): Promise<void> {
  await expect
    .poll(() => app.evaluate(({ webContents }, id) => !webContents.fromId(id), webContentsId), {
      timeout: 20_000,
      message: `Memory Saver did not free the exact hidden ${pageName} guest`
    })
    .toBe(true)
}

async function qualifyPairedGuestMemorySaver(
  { app, page, environmentId }: PairedElectronClient<ElectronTestDriver>,
  worktreeId: string,
  fallbackTab: MirroredBrowserPage,
  fixtureUrl: string
): Promise<void> {
  const urlFor = (path: string) => new URL(path, fixtureUrl).href
  const firstUrl = urlFor('/memory-first')
  const nextUrl = urlFor('/memory-next')
  const dirtyUrl = urlFor('/memory-dirty')
  const witnessUrl = urlFor('/memory-witness')
  const draftFrameUrl = urlFor('/memory-draft-frame')
  const guardUrl = urlFor('/memory-guard')
  const openGuest = async (url: string, marker: string) => {
    await createProductBrowserPage(page, url)
    const tab = await waitForMirroredBrowserPage(page, worktreeId, url)
    expect(tab.placementKind).toBe('client')
    await focusMirroredBrowserPage(page, worktreeId, tab.localPageId)
    await expect.poll(() => readClientWebviewMarker(page, url)).toBe(marker)
    const readId = () => readRegisteredMemoryGuestId(page, tab.localPageId, url)
    await expect
      .poll(readId, { message: `the ${marker} viewer owns a registered guest` })
      .not.toBeNull()
    const id = await readId()
    const guest = id === null ? null : await readMemoryGuest(app, url, id)
    if (!guest) {
      throw new Error(`The loaded ${marker} WebContents is unavailable`)
    }
    return { tab, guest }
  }
  const overlay = (tab: MirroredBrowserPage) =>
    page.locator(`[data-browser-overlay-tab-id="${tab.workspaceId}"]`)
  const fallback = overlay(fallbackTab).getByTestId('remote-browser-frame')
  await page.evaluate(async () => {
    await window.__store?.getState().updateSettings({ browserClientHostedRemoteEnabled: true })
  })
  const dirty = await openGuest(dirtyUrl, 'memory-dirty-marker')
  const draftFrame = await reportFromDraftFrame(app, dirty.guest.id, draftFrameUrl, 'edit')
  const guard = await openGuest(guardUrl, 'memory-guard-marker')
  const readGuard = () =>
    app.evaluate(({ webContents }, id) => {
      const frame = webContents.fromId(id)?.mainFrame.frames[0]
      return frame?.executeJavaScript('typeof window.onbeforeunload === "function"')
    }, guard.guest.id)
  const readDraft = () =>
    app.evaluate(
      ({ webContents }, { id, draftFrame }) => {
        const frame = webContents
          .fromId(id)
          ?.mainFrame.frames.find(
            (child) => child.url === draftFrame.url && child.frameToken === draftFrame.token
          )
        return frame?.executeJavaScript('document.querySelector("#draft")?.checked === true')
      },
      { id: dirty.guest.id, draftFrame }
    )
  await expect.poll(readGuard).toBe(true)
  await expect.poll(readDraft).toBe(true)

  const clean = await openGuest(firstUrl, 'memory-first-marker')
  await app.evaluate(async ({ webContents }, id) => {
    await webContents.fromId(id)?.executeJavaScript('document.querySelector("a")?.click()')
  }, clean.guest.id)
  await expect.poll(() => readClientWebviewMarker(page, nextUrl)).toBe('memory-next-marker')
  const saved = await readMemoryGuest(app, nextUrl, clean.guest.id)
  if (!saved) {
    throw new Error('The original guest did not finish its linked navigation')
  }
  const { id: originalId, ...savedState } = saved
  expect(originalId).toBe(clean.guest.id)
  expect(savedState.entries.slice(-2)).toEqual([firstUrl, nextUrl])
  expect(savedState.index).toBe(savedState.entries.length - 1)
  expect(savedState.cookie).toBe('kept')

  const witness = await openGuest(witnessUrl, 'memory-witness-marker')
  // A real guard had reported before its disarmed frame was replaced at the same URL.
  const previous = await reportFromDraftFrame(app, witness.guest.id, draftFrameUrl, 'arm-guard')
  await replaceDisarmedFrame(app, witness.guest.id, previous)
  await focusMirroredBrowserPage(page, worktreeId, clean.tab.localPageId)
  await expect(overlay(clean.tab)).toHaveCSS('opacity', '1')
  await expect(overlay(witness.tab)).toHaveCSS('opacity', '0')
  await expect(overlay(dirty.tab)).toHaveCSS('opacity', '0')
  await expect(overlay(guard.tab)).toHaveCSS('opacity', '0')
  expect(
    await app.evaluate(
      ({ webContents }, ids) =>
        ids.map((id) => {
          const guest = webContents.fromId(id)
          return (
            guest &&
            !guest.isBeingCaptured() &&
            !guest.debugger.isAttached() &&
            !guest.isCurrentlyAudible() &&
            !guest.isLoading() &&
            !guest.isDevToolsOpened()
          )
        }),
      [dirty.guest.id, guard.guest.id, witness.guest.id]
    )
  ).toEqual([true, true, true])
  await page.evaluate(async () => {
    await window.__store?.getState().updateSettings({
      browserGuestWorktreeRetentionBudget: true,
      browserMemorySaverHours: 1
    })
  })
  await expectGuestFreed(app, witness.guest.id, 'same-URL frame replacement')
  expect(await readMemoryGuest(app, nextUrl, originalId)).toEqual(saved)
  expect(await readDraft()).toBe(true)
  expect(await readGuard()).toBe(true)

  await focusMirroredBrowserPage(page, worktreeId, fallbackTab.localPageId)
  await expect(fallback).toBeVisible()
  await expect(overlay(clean.tab)).toHaveCSS('opacity', '0')
  await expectGuestFreed(app, originalId, 'navigated')
  expect(await readOwnedPageUrls(app, nextUrl)).toHaveLength(0)
  expect(await readDraft()).toBe(true)
  expect(await readGuard()).toBe(true)
  expect(await findMirroredBrowserPage(page, worktreeId, nextUrl)).toEqual(clean.tab)

  expect(
    await callBrowserSnapshot(page, environmentId, worktreeId, clean.tab.remotePageId)
  ).toContain('memory-next-marker')
  await expect(fallback).toBeVisible()
  const woken = await readMemoryGuest(app, nextUrl)
  if (!woken) {
    throw new Error('The remote command did not restore the original guest URL')
  }
  expect(woken).toMatchObject(savedState)
  expect(woken.id).not.toBe(originalId)

  await focusMirroredBrowserPage(page, worktreeId, clean.tab.localPageId)
  await expect(overlay(clean.tab)).toHaveCSS('opacity', '1')
  await app.evaluate(
    ({ webContents }, id) => webContents.fromId(id)?.navigationHistory.goBack(),
    woken.id
  )
  await expect.poll(() => readClientWebviewMarker(page, firstUrl)).toBe('memory-first-marker')
  await app.evaluate(
    ({ webContents }, id) => webContents.fromId(id)?.navigationHistory.goForward(),
    woken.id
  )
  await expect.poll(() => readClientWebviewMarker(page, nextUrl)).toBe('memory-next-marker')

  await focusMirroredBrowserPage(page, worktreeId, witness.tab.localPageId)
  await expect(overlay(witness.tab)).toHaveCSS('opacity', '1')
  await expect
    .poll(() => readClientWebviewMarker(page, witnessUrl), {
      timeout: 30_000,
      message: 'Selecting the discarded witness did not attach it at its saved URL'
    })
    .toBe('memory-witness-marker')
  await expect(
    page.locator(`[data-browser-client-page-id="${witness.tab.localPageId}"]:not([aria-hidden])`)
  ).toBeInViewport()
  const attached = await readMemoryGuest(app, witnessUrl)
  expect(attached).toMatchObject({ id: expect.any(Number) })
  expect(attached?.id).not.toBe(witness.guest.id)
}

async function runClientHostedBrowserJourney(args: {
  hostApp: ElectronApplication
  offer: RuntimeDesktopPairingOffer
  repoPath: string
  testInfo: TestInfo
  topology: 'headed' | 'headless'
}): Promise<void> {
  const fixture = await startBrowserFixture()
  let client: PairedElectronClient<ElectronTestDriver> | null = null
  try {
    const name = `STA-4150 ${args.topology} client-hosted browser`
    client =
      args.topology === 'headless'
        ? await launchPairedElectronClientWithoutFocusEmulation(args.offer, args.testInfo, name, {
            ...loopbackRuntimeEnv,
            QUIRKY_E2E_PAIRED_GUEST_MEMORY_SAVER: '1'
          })
        : await launchPairedElectronClient(args.offer, args.testInfo, name, {
            extraEnv: loopbackRuntimeEnv
          })
    assertOnlyLoopbackListeners(client.app.process().pid)
    forwardRendererConsole(client.page, args.testInfo)
    const worktreeId = await findPairedWorktreeId(client.page, args.repoPath)
    await selectPairedWorktree(client.page, client.environmentId, worktreeId)

    await createProductBrowserPage(client.page, fixture.clientUrl)
    const clientHostedPage = await waitForMirroredBrowserPage(
      client.page,
      worktreeId,
      fixture.clientUrl
    )
    expect(clientHostedPage.placementKind).toBe('client')
    await focusMirroredBrowserPage(client.page, worktreeId, clientHostedPage.localPageId)

    await expect
      .poll(() => readClientWebviewMarker(client!.page, fixture.clientUrl), {
        timeout: 60_000,
        message: 'client-hosted Electron guest never rendered the fixture'
      })
      .toBe('client-hosted-marker')
    expect(await readOwnedPageUrls(client.app, fixture.clientUrl)).toHaveLength(1)
    expect(await readOwnedPageUrls(args.hostApp, fixture.clientUrl)).toHaveLength(0)
    await expect(client.page.getByTestId('remote-browser-frame')).toHaveCount(0)
    expect(
      await callBrowserSnapshot(
        client.page,
        client.environmentId,
        worktreeId,
        clientHostedPage.remotePageId
      )
    ).toContain('client-hosted-marker')
    await expectUrlGuardHolds(
      client.page,
      client.environmentId,
      worktreeId,
      clientHostedPage.remotePageId,
      { pageUrl: fixture.clientUrl, otherUrl: fixture.serverUrl }
    )

    await client.page.evaluate(async () => {
      await window.__store?.getState().updateSettings({
        browserClientHostedRemoteEnabled: false
      })
    })
    expect(await readOwnedPageUrls(client.app, fixture.clientUrl)).toHaveLength(1)

    await createProductBrowserPage(client.page, fixture.serverUrl)
    const serverHostedPage = await waitForMirroredBrowserPage(
      client.page,
      worktreeId,
      fixture.serverUrl
    )
    expect(serverHostedPage.placementKind).not.toBe('client')
    await focusMirroredBrowserPage(client.page, worktreeId, serverHostedPage.localPageId)
    await expect(client.page.getByTestId('remote-browser-frame').first()).toBeVisible({
      timeout: 60_000
    })
    await expect
      .poll(() => readOwnedPageUrls(args.hostApp, fixture.serverUrl), {
        timeout: 60_000,
        message: 'server-hosted fallback never loaded on the paired runtime'
      })
      .toHaveLength(1)
    expect(await readOwnedPageUrls(client.app, fixture.serverUrl)).toHaveLength(0)
    expect(await readOwnedPageUrls(client.app, fixture.clientUrl)).toHaveLength(1)
    await expectUrlGuardHolds(
      client.page,
      client.environmentId,
      worktreeId,
      serverHostedPage.remotePageId,
      { pageUrl: fixture.serverUrl, otherUrl: fixture.clientUrl }
    )
    if (args.topology === 'headless') {
      const pairedClient = client
      await test.step('preserve the trusted iframe draft and wake the exact clean guests', () =>
        qualifyPairedGuestMemorySaver(
          pairedClient,
          worktreeId,
          serverHostedPage,
          fixture.clientUrl
        ))
      await test.step('retain the admitted guest and isolate the second profile', () =>
        qualifyAdmittedBrowserProfileRefresh(
          pairedClient,
          args.repoPath,
          fixture.clientUrl,
          args.testInfo
        ))
      await qualifyBlankBrowserAddressFocus(client.page, fixture.clientUrl, args.testInfo)
    }
  } finally {
    await client?.dispose()
    await fixture.close()
  }
}

test('hosts a paired browser on the viewing desktop and keeps the kill switch new-page-only', async ({
  electronApp,
  quirkyPage,
  testRepoPath
}, testInfo) => {
  test.setTimeout(300_000)
  await waitForSessionReady(quirkyPage)
  await waitForActiveWorktree(quirkyPage)
  await ensureTerminalVisible(quirkyPage)
  const offer = await createRuntimeDesktopPairingOffer(quirkyPage, 'this-computer')
  assertOnlyLoopbackListeners(electronApp.process().pid)
  await runClientHostedBrowserJourney({
    hostApp: electronApp,
    offer,
    repoPath: testRepoPath,
    testInfo,
    topology: 'headed'
  })
})

test('hosts a paired browser from a headless server and preserves server fallback', async ({
  testRepoPath
}, testInfo) => {
  test.setTimeout(300_000)
  const host = await launchHeadlessPairedRuntimeHost({ loopbackOnly: true })
  try {
    assertOnlyLoopbackListeners(host.app.process().pid)
    await host.client.call('repo.add', { path: testRepoPath, kind: 'git' })
    await host.client.call('terminal.create', {
      worktree: `path:${testRepoPath}`,
      title: 'Client-hosted browser canary'
    })
    await runClientHostedBrowserJourney({
      hostApp: host.app,
      offer: host.offer,
      repoPath: testRepoPath,
      testInfo,
      topology: 'headless'
    })
  } finally {
    await host.dispose()
  }
})
