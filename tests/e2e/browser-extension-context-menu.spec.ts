import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

test('dispatches a native browser context-menu selection to the installed extension', async ({
  electronApp,
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  const worktreeId = await waitForActiveWorktree(quirkyPage)
  const profile = await quirkyPage.evaluate(() =>
    window.api.browser.sessionCreateProfile({ scope: 'isolated', label: 'Menu fixture' })
  )
  if (!profile) {
    throw new Error('Fixture profile was not created')
  }
  const sessionHome = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const root = join(
    sessionHome,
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
  const name = 'Quirky menu fixture'
  const version = '1.0'
  const permissions = ['contextMenus']
  await mkdir(packageRoot, { recursive: true })
  await Promise.all([
    writeFile(
      join(root, 'installed.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: [{ id, directory, name, version, enabled: true, permissions, hostPermissions: [] }]
      })
    ),
    writeFile(
      join(packageRoot, 'manifest.json'),
      JSON.stringify({
        name,
        version,
        manifest_version: 3,
        key: key.toString('base64'),
        permissions,
        background: { service_worker: 'background.js' }
      })
    ),
    writeFile(
      join(packageRoot, 'background.js'),
      `
      chrome.runtime.onInstalled.addListener(() => {
        chrome.contextMenus.create({id: 'toggle', title: 'Toggle fixture mode', type: 'checkbox', contexts: ['page']});
      });
      chrome.contextMenus.onClicked.addListener((info) => {
        if (info.menuItemId === 'toggle' && info.checked) {
          chrome.contextMenus.update('toggle', {title: 'Fixture mode enabled'});
        }
      });
    `
    )
  ])
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.end('<!doctype html><title>Menu fixture site</title><main>Right-click fixture</main>')
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Fixture site did not bind')
    }
    const url = `http://127.0.0.1:${address.port}/`
    await quirkyPage.evaluate(
      ({ worktreeId, profile, url }) => {
        window.__store?.getState().createBrowserTab(worktreeId, url, {
          activate: true,
          browserPageId: 'extension-menu-fixture',
          sessionPartition: profile.partition,
          sessionProfileId: profile.id
        })
      },
      { worktreeId, profile, url }
    )
    await expect
      .poll(() =>
        electronApp.evaluate(
          ({ webContents }, target) =>
            webContents
              .getAllWebContents()
              .some((item) => item.getType() === 'webview' && item.getURL() === target),
          url
        )
      )
      .toBe(true)
    const guest = quirkyPage.locator('webview:visible')
    const menu = quirkyPage.getByTestId('browser-context-menu')
    const openMenu = async (title: string) => {
      const row = menu.getByRole('menuitemcheckbox', { name: title })
      await expect
        .poll(async () => {
          if (await menu.isVisible()) {
            await quirkyPage.keyboard.press('Escape')
          }
          await guest.click({ button: 'right', position: { x: 80, y: 60 } })
          const group = menu.getByRole('menuitem', { name })
          if (await group.isVisible()) {
            await group.click()
          }
          return row.isVisible()
        })
        .toBe(true)
      return row
    }
    const toggle = await openMenu('Toggle fixture mode')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await toggle.click()
    await expect(await openMenu('Fixture mode enabled')).toHaveAttribute('aria-checked', 'true')
    await test
      .info()
      .attach('browser-extension-context-menu', {
        body: await quirkyPage.screenshot(),
        contentType: 'image/png'
      })
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  }
})
