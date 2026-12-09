import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const PAGE_ID = 'browser-extension-surface-fixture-page'
const WORKER_READY = 'Worker ready: ungestured open refused'
const ACTION_COMPLETE = 'Worker action 1: one open'
const ISOLATED_SURFACE = {
  sameProfile: true,
  appSession: false,
  privilegedApi: 'undefined',
  nodeApi: 'undefined',
  tokenExposed: false
}

const WORKER = `
let clicks = 0
chrome.action.onClicked.addListener(({ id }) => {
  const click = ++clicks
  const first = chrome.sidePanel.open({ tabId: id })
  const replay = chrome.sidePanel.open({ tabId: id })
  void Promise.allSettled([first, replay]).then(async (results) => {
    const opened = results.filter(({ status }) => status === 'fulfilled').length
    await chrome.action.setTitle({ title: 'Worker action ' + click + ': ' +
      (opened === 1 ? 'one open' : opened + ' opens') })
  })
})
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel.setOptions({ path: 'worker-panel.html' })
  try {
    await chrome.sidePanel.open({ windowId: -2 })
  } catch (error) {
    if (String(error).includes('user gesture')) {
      await chrome.action.setTitle({ title: ${JSON.stringify(WORKER_READY)} })
    }
  }
})
`

for (const mode of ['popup', 'worker'] as const) {
  test(`isolates the extension ${mode} action and refuses background surfaces`, async ({
    electronApp,
    quirkyPage
  }) => {
    await waitForSessionReady(quirkyPage)
    const worktreeId = await waitForActiveWorktree(quirkyPage)
    const profile = await quirkyPage.evaluate(() =>
      window.api.browser.sessionCreateProfile({ scope: 'isolated', label: 'Extension test' })
    )
    if (!profile) {
      throw new Error('Fixture browser profile could not be created')
    }
    const userDataPath = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const root = join(
      userDataPath,
      'Browser Extensions',
      createHash('sha256').update(profile.partition).digest('hex')
    )
    const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const key = publicKey.export({ type: 'spki', format: 'der' })
    const id = createHash('sha256')
      .update(key)
      .digest('hex')
      .slice(0, 32)
      .replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    const directory = randomUUID()
    const packageRoot = join(root, directory)
    await mkdir(packageRoot, { recursive: true })
    const permissions = mode === 'worker' ? ['sidePanel'] : []
    await Promise.all([
      writeFile(
        join(root, 'installed.json'),
        JSON.stringify({
          schemaVersion: 1,
          entries: [
            {
              id,
              directory,
              name: 'Quirky action fixture',
              version: '1.0',
              enabled: true,
              permissions,
              hostPermissions: []
            }
          ]
        })
      ),
      writeFile(
        join(packageRoot, 'manifest.json'),
        JSON.stringify({
          manifest_version: 3,
          name: 'Quirky action fixture',
          version: '1.0',
          key: key.toString('base64'),
          permissions,
          action: mode === 'popup' ? { default_popup: 'popup.html' } : {},
          side_panel: { default_path: 'panel.html' },
          ...(mode === 'worker' && { background: { service_worker: 'worker.js' } })
        })
      ),
      writeFile(
        join(packageRoot, 'popup.html'),
        '<!doctype html><title>Fixture popup</title>Popup'
      ),
      writeFile(
        join(packageRoot, 'panel.html'),
        '<!doctype html><title>Fixture panel</title>Panel'
      ),
      ...(mode === 'worker'
        ? [
            writeFile(join(packageRoot, 'worker.js'), WORKER),
            writeFile(
              join(packageRoot, 'worker-panel.html'),
              '<!doctype html><title>Worker panel</title>Panel'
            )
          ]
        : [])
    ])
    await quirkyPage.evaluate(
      ({ target, partition, profileId, pageId }) => {
        window.__store?.getState().createBrowserTab(target, 'about:blank', {
          activate: true,
          browserPageId: pageId,
          sessionPartition: partition,
          sessionProfileId: profileId
        })
      },
      { target: worktreeId, partition: profile.partition, profileId: profile.id, pageId: PAGE_ID }
    )
    const host = await electronApp.browserWindow(quirkyPage)
    const hostId = await host.evaluate((window) => window.webContents.id)
    await expect
      .poll(() =>
        electronApp.evaluate(
          ({ session, webContents }, fixture) => {
            const ses = session.fromPartition(fixture.partition)
            return (
              Boolean(ses.extensions.getExtension(fixture.id)) &&
              webContents
                .getAllWebContents()
                .some(
                  (contents) =>
                    contents.getType() === 'webview' &&
                    contents.hostWebContents?.id === fixture.hostId &&
                    contents.session === ses
                )
            )
          },
          { hostId, id, partition: profile.partition }
        )
      )
      .toBe(true)
    const actions = quirkyPage.getByRole('button', { name: 'Extensions', exact: true })
    await expect
      .poll(() =>
        quirkyPage.evaluate(async (pageId) => {
          const list = await window.api.browser.extensionSurfaces?.({
            kind: 'list',
            browserPageId: pageId
          })
          return list && 'items' in list ? list.items.map(({ title }) => title) : null
        }, PAGE_ID)
      )
      .toEqual(expect.arrayContaining([mode === 'worker' ? WORKER_READY : 'Quirky action fixture']))

    const loadedSurface = (filename: string) =>
      electronApp.evaluate(
        async ({ session, webContents }, args) => {
          const url = `chrome-extension://${args.id}/${args.filename}`
          const contents = webContents
            .getAllWebContents()
            .find((candidate) => candidate.getURL() === url)
          if (!contents) {
            return null
          }
          return {
            sameProfile: contents.session === session.fromPartition(args.partition),
            appSession: contents.session === session.defaultSession,
            privilegedApi: await contents.executeJavaScript('typeof window.api'),
            nodeApi: await contents.executeJavaScript('typeof window.require'),
            tokenExposed: new URL(contents.getURL()).searchParams.has('__quirky_extension_surface')
          }
        },
        { id, filename, partition: profile.partition }
      )
    await actions.click()
    const button = quirkyPage.getByRole('button', {
      name: mode === 'worker' ? 'Run action' : 'Open popup'
    })
    const foreground = await host.evaluate(
      (window) => window.isVisible() && !window.isMinimized() && window.isFocused()
    )
    await button.click()
    if (!foreground) {
      await expect(quirkyPage.getByRole('alert')).toHaveText('Could not open the extension.')
      if (mode === 'worker') {
        await expect(quirkyPage.getByText(WORKER_READY, { exact: true })).toBeVisible()
      }
      expect(await loadedSurface(mode === 'worker' ? 'worker-panel.html' : 'popup.html')).toBeNull()
      return
    }

    const panel = mode === 'worker' ? 'worker-panel.html' : 'panel.html'
    if (mode === 'popup') {
      await expect.poll(() => loadedSurface('popup.html')).toEqual(ISOLATED_SURFACE)
      await quirkyPage.getByRole('button', { name: 'Close extension' }).click()
      await quirkyPage.getByRole('button', { name: 'Open side panel' }).click()
    }
    await expect.poll(() => loadedSurface(panel)).toEqual(ISOLATED_SURFACE)
    if (mode === 'worker') {
      await actions.click()
      await expect(quirkyPage.getByText(ACTION_COMPLETE, { exact: true })).toBeVisible()
      await actions.click()
    }
    await test.info().attach('extension-side-panel', {
      body: await quirkyPage.screenshot(),
      contentType: 'image/png'
    })
    await quirkyPage.getByRole('button', { name: 'Close extension' }).click()
    await expect.poll(() => loadedSurface(panel)).toBeNull()
  })
}
