import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const PAGE_ID = 'browser-extension-surface-fixture-page'

test('runs an extension popup and panel only in the guest profile', async ({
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
            permissions: ['declarativeNetRequest'],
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
        permissions: ['declarativeNetRequest'],
        declarative_net_request: {
          rule_resources: [{ id: 'fixture', path: 'rules.json', enabled: true }]
        },
        action: { default_popup: 'popup.html' },
        side_panel: { default_path: 'panel.html' }
      })
    ),
    writeFile(
      join(packageRoot, 'rules.json'),
      JSON.stringify([
        {
          id: 1,
          action: { type: 'block' },
          condition: { urlFilter: '/extension-fixture-blocked|' }
        }
      ])
    ),
    writeFile(join(packageRoot, 'popup.html'), '<!doctype html><title>Fixture popup</title>Popup'),
    writeFile(join(packageRoot, 'panel.html'), '<!doctype html><title>Fixture panel</title>Panel')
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
  const actions = quirkyPage.getByRole('button', { name: 'Extensions', exact: true })
  await expect
    .poll(() =>
      quirkyPage.evaluate(async (pageId) => {
        const list = await window.api.browser.extensionSurfaces?.({
          kind: 'list',
          browserPageId: pageId
        })
        return list && 'items' in list ? list.items.map(({ name }) => name) : []
      }, PAGE_ID)
    )
    .toContain('Quirky action fixture')

  await actions.click()
  await quirkyPage.getByRole('button', { name: 'Open popup' }).click()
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
  await expect
    .poll(() => loadedSurface('popup.html'))
    .toEqual({
      sameProfile: true,
      appSession: false,
      privilegedApi: 'undefined',
      nodeApi: 'undefined',
      tokenExposed: false
    })
  await quirkyPage.getByRole('button', { name: 'Close extension' }).click()
  await quirkyPage.getByRole('button', { name: 'Open side panel' }).click()
  await expect
    .poll(() => loadedSurface('panel.html'))
    .toEqual({
      sameProfile: true,
      appSession: false,
      privilegedApi: 'undefined',
      nodeApi: 'undefined',
      tokenExposed: false
    })
  await test.info().attach('extension-side-panel', {
    body: await quirkyPage.screenshot(),
    contentType: 'image/png'
  })
  await quirkyPage.getByRole('button', { name: 'Close extension' }).click()
  await expect.poll(() => loadedSurface('panel.html')).toBeNull()

  const requests: string[] = []
  const server = createServer((request, response) => {
    requests.push(request.url ?? '')
    if (request.url === '/') {
      response.setHeader('Content-Type', 'text/html')
      response.end(`<!doctype html><body><script>
        Promise.allSettled([
          fetch('/extension-fixture-allowed'),
          fetch('/extension-fixture-blocked')
        ]).then(results => {
          document.body.dataset.fixture = results.map(({ status }) => status).join(',');
        });
      </script>`)
    } else {
      response.end('fixture')
    }
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Fixture HTTP server did not bind')
    }
    const url = `http://127.0.0.1:${address.port}/`
    await electronApp.evaluate(
      async ({ session, webContents }, { partition, url }) => {
        const owner = session.fromPartition(partition)
        const guest = webContents
          .getAllWebContents()
          .find((item) => item.getType() === 'webview' && item.session === owner)
        if (!guest) {
          throw new Error('Fixture browser tab did not attach')
        }
        await guest.loadURL(url)
      },
      { partition: profile.partition, url }
    )
    await expect
      .poll(() =>
        electronApp.evaluate(
          ({ webContents }, target) =>
            webContents
              .getAllWebContents()
              .find((item) => item.getURL() === target)
              ?.executeJavaScript('document.body.dataset.fixture'),
          url
        )
      )
      .toBe('fulfilled,rejected')
    expect(requests).toContain('/extension-fixture-allowed')
    expect(requests).not.toContain('/extension-fixture-blocked')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
})
