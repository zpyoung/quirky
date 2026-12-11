import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, protocol, session } from 'electron'
import { applyBackgroundActivationPolicy } from '../../../window/foreground-activation-policy'
import { openCookieDebuggerSession } from '../../browser-cookie-debugger-session'
import { BrowserExtensionProfile } from '../browser-extension-profile'
import { createWorkerCookieStore } from './worker-cookie-store'
import { EXTENSION_WORKER_CUSTOM_SCHEME, EXTENSION_WORKER_SCHEME } from './worker-protocol'

const output = join(__dirname, 'result.json')
const prefix = 'QUIRKY_COOKIE_CHECK '
const ready = 'QUIRKY_COOKIE_EVENTS_READY'
const url = 'https://app.example.test/'
const approvedTopLevelSite = 'https://top.test'
const hosts = ['*://app.example.test/*', `${approvedTopLevelSite}/*`]
protocol.registerSchemesAsPrivileged([EXTENSION_WORKER_CUSTOM_SCHEME])
applyBackgroundActivationPolicy()
app.on('window-all-closed', () => {})

async function run() {
  await app.whenReady()
  const target = session.fromPartition('persist:worker-cookie-check')
  const foreign = session.fromPartition('persist:worker-cookie-foreign')
  await Promise.all([
    target.cookies.set({ url, domain: 'example.test', name: 'parent', value: 'parent' }),
    target.cookies.set({ url: 'https://outside.test/', name: 'outside', value: 'outside' }),
    foreign.cookies.set({ url, name: 'foreign', value: 'foreign' }),
    session.defaultSession.cookies.set({ url, name: 'default', value: 'default' })
  ])
  const cdp = openCookieDebuggerSession(target)
  const { debugger: debug } = await cdp.attach()
  try {
    const seed = await debug.sendCommand('Network.setCookie', {
      url,
      name: 'scope',
      value: 'partitioned',
      path: '/',
      secure: true,
      sameSite: 'None',
      partitionKey: { topLevelSite: 'https://example.test', hasCrossSiteAncestor: false }
    })
    if (!seed || typeof seed !== 'object' || !('success' in seed) || seed.success !== true) {
      throw new Error('Could not seed partitioned cookie')
    }
    const { publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'der' },
      privateKeyEncoding: { type: 'pkcs8', format: 'der' }
    })
    const id = Array.from(
      createHash('sha256').update(publicKey).digest('hex').slice(0, 32),
      (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))
    ).join('')
    const source = join(__dirname, 'extension')
    await mkdir(source)
    await writeFile(
      join(source, 'manifest.json'),
      JSON.stringify({
        key: publicKey.toString('base64'),
        name: 'Cookie Check',
        version: '1.0',
        manifest_version: 3,
        permissions: ['cookies'],
        host_permissions: hosts,
        background: { service_worker: 'worker.js' }
      })
    )
    await writeFile(
      join(source, 'worker.js'),
      `
    (async () => {
      const cookies = chrome.cookies;
      const url = ${JSON.stringify(url)};
      const expiry = Math.floor(Date.now() / 1000) + 3600;
      const report = (result) => console.log(${JSON.stringify(prefix)} + JSON.stringify(result));
      const added = Promise.withResolvers();
      const removedEvent = Promise.withResolvers();
      const partitionEvent = Promise.withResolvers();
      const observed = [];
      cookies.onChanged.addListener(({ cookie, removed, cause }) => {
        observed.push(cookie.value);
        if (cookie.name === 'scope' && cookie.path === '/' && cookie.value === 'root') {
          (removed ? removedEvent : added).resolve(cause);
        }
        if (cookie.value === 'admitted-partition' && !removed) {
          partitionEvent.resolve(cookie.partitionKey);
        }
      });
      const root = await cookies.set({ url, name: 'scope', value: 'root', secure: true, httpOnly: true, sameSite: 'strict', expirationDate: expiry });
      const addedCause = await added.promise;
      console.log(${JSON.stringify(ready)});
      const partitionKey = await partitionEvent.promise;
      const nested = await cookies.set({ url: url + 'nested/page', name: 'scope', value: 'nested', sameSite: 'lax' });
      const domain = await cookies.set({ url, domain: 'app.example.test', name: 'domain', value: 'domain', sameSite: 'no_restriction', secure: true });
      const names = (await cookies.getAll({})).map((cookie) => cookie.name).sort();
      const ordered = await cookies.getAll({ url: url + 'nested/page', name: 'scope' });
      const ties = await cookies.getAll({ url, path: '/' });
      const filtered = await cookies.getAll({ domain: '.example.test', path: '/nested', secure: false, session: true });
      const callback = Promise.withResolvers();
      cookies.get({ url: url + 'nested/page', name: 'scope' }, callback.resolve);
      const longest = await callback.promise;
      const refused = Promise.withResolvers();
      cookies.get({ url: 'https://outside.test/', name: 'outside' }, () => refused.resolve(Boolean(chrome.runtime.lastError)));
      const denied = await refused.promise;
      const partitionRefused = await cookies.remove({ url, name: 'scope', partitionKey: { topLevelSite: 'https://example.test' } }).then(() => false, () => true);
      const removed = await cookies.remove({ url: 'https://APP.EXAMPLE.TEST', name: 'scope', storeId: '0' });
      const removedCause = await removedEvent.promise;
      const stores = await cookies.getAllCookieStores();
      const http = 'http://app.example.test/';
      const plain = await cookies.set({ url: http, name: 'plain', value: 'plain' });
      await cookies.remove({ url: http, name: 'plain' });
      const httpRoundTrip = plain?.sameSite === 'unspecified' && !plain.secure && (await cookies.get({ url: http, name: 'plain' })) === null;
      report({
        root: root?.value === 'root' && root.hostOnly && root.domain === 'app.example.test' && root.path === '/' && root.secure && root.httpOnly && !root.session && root.sameSite === 'strict' && root.expirationDate === expiry && root.storeId === '0',
        nested: nested?.value === 'nested' && nested.path === '/nested' && nested.session && !nested.secure && !nested.httpOnly && nested.sameSite === 'lax',
        domain: domain?.domain === '.app.example.test' && !domain.hostOnly && domain.sameSite === 'no_restriction',
        enumerable: JSON.stringify(names) === JSON.stringify(['domain', 'scope', 'scope']),
        filtered: filtered.length === 1 && filtered[0].value === 'nested',
        ordered: ordered.length === 2 && ordered[0].value === 'nested' && ordered[1].value === 'root',
        creationOrder: ties.length === 2 && ties[0].name === 'scope' && ties[1].name === 'domain',
        longest: longest?.value === 'nested', denied, partitionRefused,
        httpRoundTrip,
        changeEvents: addedCause === 'explicit' && removedCause === 'explicit' &&
          partitionKey?.topLevelSite === ${JSON.stringify(approvedTopLevelSite)} &&
          partitionKey?.hasCrossSiteAncestor === true &&
          !observed.includes('unadmitted-partition') && !observed.includes('partitioned'),
        canonical: removed?.url === url && removed.name === 'scope' && removed.storeId === '0',
        removed: (await cookies.get({ url, name: 'scope' })) === null,
        survivingPath: (await cookies.get({ url: url + 'nested/page', name: 'scope' }))?.value === 'nested',
        stores: JSON.stringify(stores) === JSON.stringify([{ id: '0', tabIds: [17] }])
      });
    })().catch(() => console.log(${JSON.stringify(prefix)} + JSON.stringify({ workerFailed: true })));`
    )
    const report = Promise.withResolvers<unknown>()
    const listenersReady = Promise.withResolvers<void>()
    target.serviceWorkers.on('console-message', (_event, message) => {
      if (message.message.startsWith(prefix)) {
        report.resolve(JSON.parse(message.message.slice(prefix.length)))
      } else if (message.message === ready) {
        listenersReady.resolve()
      }
    })
    const profile = new BrowserExtensionProfile(
      join(__dirname, 'catalog'),
      () => true,
      () => target
    )
    try {
      await profile.prepare(
        target,
        () => ({
          currentWindowId: 3,
          tabs: [
            {
              id: 17,
              windowId: 3,
              index: 0,
              active: true,
              status: 'complete',
              audible: false,
              muted: false,
              contents: { getURL: () => url, getTitle: () => 'Fixture' }
            }
          ]
        }),
        undefined,
        createWorkerCookieStore
      )
      await profile.install(id, source, {
        name: 'Cookie Check',
        version: '1.0',
        permissions: ['cookies'],
        hostPermissions: hosts
      })
      if (!target.extensions.getExtension(id)) {
        throw new Error('Could not load cookie fixture extension')
      }
      await listenersReady.promise
      for (const [topLevelSite, value] of [
        ['https://unrelated.test', 'unadmitted-partition'],
        [approvedTopLevelSite, 'admitted-partition']
      ]) {
        await debug.sendCommand('Network.setCookie', {
          url,
          name: 'event-scope',
          value,
          path: '/',
          secure: true,
          sameSite: 'None',
          partitionKey: { topLevelSite, hasCrossSiteAncestor: true }
        })
      }
      const worker = await report.promise
      // The native URL getter includes all partition keys. Only the original CHIPS value may survive at /.
      const rootCookies = await target.cookies.get({ url, name: 'scope' })
      await writeFile(
        output,
        JSON.stringify({
          worker,
          chipsUntouched: rootCookies.length === 1 && rootCookies[0].value === 'partitioned',
          defaultHandler:
            session.defaultSession.protocol.isProtocolHandled(EXTENSION_WORKER_SCHEME),
          foreignHandler: foreign.protocol.isProtocolHandled(EXTENSION_WORKER_SCHEME)
        })
      )
    } finally {
      await profile.retire()
    }
  } finally {
    cdp.dispose()
  }
}

void run().then(
  () => app.exit(0),
  async () => {
    await writeFile(output, JSON.stringify({ fixtureFailed: true }))
    app.exit(1)
  }
)
