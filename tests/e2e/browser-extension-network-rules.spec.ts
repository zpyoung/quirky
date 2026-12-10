import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { expect, test } from './helpers/quirky-app'
import { waitForActiveWorktree, waitForSessionReady } from './helpers/store'

const PAGE_ID = 'browser-extension-network-rules-fixture-page'

test('applies native extension network rules to requests from the isolated browser guest', async ({
  electronApp,
  quirkyPage
}) => {
  await waitForSessionReady(quirkyPage)
  const worktreeId = await waitForActiveWorktree(quirkyPage)
  const profile = await quirkyPage.evaluate(() =>
    window.api.browser.sessionCreateProfile({ scope: 'isolated', label: 'Network rules fixture' })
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
  const metadata = {
    name: 'Quirky network rules fixture',
    version: '1.0',
    permissions: ['declarativeNetRequest']
  }
  await mkdir(packageRoot, { recursive: true })
  await Promise.all([
    writeFile(
      join(root, 'installed.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: [{ ...metadata, id, directory, enabled: true, hostPermissions: [] }]
      })
    ),
    writeFile(
      join(packageRoot, 'manifest.json'),
      JSON.stringify({
        ...metadata,
        manifest_version: 3,
        key: key.toString('base64'),
        declarative_net_request: {
          rule_resources: [{ id: 'fixture', path: 'rules.json', enabled: true }]
        }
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
    )
  ])

  await quirkyPage.evaluate(
    ({ worktreeId, profile, pageId }) => {
      window.__store?.getState().createBrowserTab(worktreeId, 'about:blank', {
        activate: true,
        browserPageId: pageId,
        sessionPartition: profile.partition,
        sessionProfileId: profile.id
      })
    },
    { worktreeId, profile, pageId: PAGE_ID }
  )
  const host = await electronApp.browserWindow(quirkyPage)
  const hostId = await host.evaluate((window) => window.webContents.id)
  const fixture = { hostId, id, partition: profile.partition }
  await expect
    .poll(() =>
      electronApp.evaluate(({ session, webContents }, { hostId, id, partition }) => {
        const owner = session.fromPartition(partition)
        return (
          Boolean(owner.extensions.getExtension(id)) &&
          webContents
            .getAllWebContents()
            .some(
              (item) =>
                item.getType() === 'webview' &&
                item.hostWebContents?.id === hostId &&
                item.session === owner
            )
        )
      }, fixture)
    )
    .toBe(true)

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
    const guestId = await electronApp.evaluate(
      async ({ session, webContents }, { hostId, partition, url }) => {
        const owner = session.fromPartition(partition)
        const guest = webContents
          .getAllWebContents()
          .find(
            (item) =>
              item.getType() === 'webview' &&
              item.hostWebContents?.id === hostId &&
              item.session === owner
          )
        if (!guest) {
          throw new Error('Fixture browser tab did not attach')
        }
        await guest.loadURL(url)
        return guest.id
      },
      { ...fixture, url }
    )
    await expect
      .poll(() =>
        electronApp.evaluate(
          ({ webContents }, id) =>
            webContents.fromId(id)?.executeJavaScript('document.body.dataset.fixture'),
          guestId
        )
      )
      .toBe('fulfilled,rejected')
    expect(requests).toContain('/extension-fixture-allowed')
    expect(requests).not.toContain('/extension-fixture-blocked')
  } finally {
    server.closeAllConnections()
    const closed = Promise.withResolvers<void>()
    server.close((error) => (error ? closed.reject(error) : closed.resolve()))
    await closed.promise
  }
})
