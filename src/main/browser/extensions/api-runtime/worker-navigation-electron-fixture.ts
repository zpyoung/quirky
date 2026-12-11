import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { app, BrowserWindow, protocol, session, webFrameMain } from 'electron'
import { applyBackgroundActivationPolicy } from '../../../window/foreground-activation-policy'
import { BrowserExtensionProfile } from '../browser-extension-profile'
import { translateDnrRegex } from '../declarative-net-request/regex/regex-filter'
import { observeExtensionNavigation } from './web-navigation'
import {
  EXTENSION_WORKER_CALL,
  EXTENSION_WORKER_CUSTOM_SCHEME,
  EXTENSION_WORKER_SCHEME
} from './worker-protocol'

const root = __dirname
const output = join(root, 'result.json')
const reportPrefix = 'QUIRKY_WORKER_RESULT '

protocol.registerSchemesAsPrivileged([EXTENSION_WORKER_CUSTOM_SCHEME])
applyBackgroundActivationPolicy()
// The fixture opens and destroys two independent hidden windows in sequence.
app.on('window-all-closed', () => {})

type FixtureIdentity = { publicKey: Buffer; id: string }

function fixtureIdentity(): FixtureIdentity {
  const { publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  })
  const hex = createHash('sha256').update(publicKey).digest('hex').slice(0, 32)
  return {
    publicKey,
    id: [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('')
  }
}

async function installTarget(
  profile: BrowserExtensionProfile,
  directory: string,
  target: FixtureIdentity,
  name: string
): Promise<void> {
  const metadata = { name, version: '1.0', permissions: [], hostPermissions: [] }
  await mkdir(directory)
  await writeFile(
    join(directory, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      key: target.publicKey.toString('base64'),
      name: metadata.name,
      version: metadata.version,
      description: `${name} description`
    })
  )
  await profile.install(target.id, directory, metadata)
}

async function exercise(
  type: 'classic' | 'module',
  key: Buffer,
  id: string,
  target: FixtureIdentity,
  webOrigin: string
) {
  const origin = `chrome-extension://${id}`
  const ses = session.fromPartition(`persist:worker-probe-${type}`)
  const otherSession = session.fromPartition(`persist:worker-foreign-${type}`)
  const profile = new BrowserExtensionProfile(
    join(root, `profile-${type}`),
    () => true,
    () => ses
  )
  const otherProfile = new BrowserExtensionProfile(
    join(root, `foreign-${type}`),
    () => true,
    () => otherSession
  )
  const page = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true } })
  const local = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true } })
  const foreign = new BrowserWindow({
    show: false,
    webPreferences: { session: otherSession, sandbox: true }
  })
  const guest = page.webContents
  await Promise.all([page.loadURL(`${webOrigin}/initial`), foreign.loadURL(`${webOrigin}/foreign`)])
  const localPath = join(root, 'private.html')
  await writeFile(localPath, '<html lang="de"><title>Private local document</title></html>')
  await local.loadFile(localPath)
  observeExtensionNavigation(
    guest,
    (process, routing) => webFrameMain.fromId(process, routing),
    (event) => profile.deliverNavigation(guest, event)
  )
  const directory = join(root, type)
  await mkdir(join(directory, 'scripts'), { recursive: true, mode: 0o700 })
  const report = Promise.withResolvers<unknown>()
  ses.serviceWorkers.on('console-message', (_event, details) => {
    if (details.message.startsWith(reportPrefix)) {
      const value: unknown = JSON.parse(details.message.slice(reportPrefix.length))
      report.resolve(value)
    } else if (details.message === 'QUIRKY_WORKER_SAME_DOCUMENT') {
      void guest.executeJavaScript(
        `history.pushState({}, '', location.href); location.hash = 'fragment';`
      )
    }
  })
  const metadata = {
    name: `Worker ${type}`,
    version: '1.0',
    permissions: ['storage', 'nativeMessaging', 'webNavigation', 'management', 'webRequest'],
    hostPermissions: ['http://127.0.0.1/*']
  }
  await writeFile(
    join(directory, 'manifest.json'),
    JSON.stringify({
      name: metadata.name,
      version: metadata.version,
      manifest_version: 3,
      key: key.toString('base64'),
      permissions: metadata.permissions,
      host_permissions: metadata.hostPermissions,
      background: {
        service_worker: 'scripts/background.js',
        ...(type === 'module' ? { type } : {})
      },
      web_accessible_resources: [{ resources: ['*'], matches: ['<all_urls>'] }],
      sandbox: { pages: ['sandbox.html'] },
      content_security_policy: {
        extension_pages: "script-src 'self'; object-src 'none'; connect-src 'self'",
        sandbox: `sandbox allow-scripts; script-src 'self'; connect-src ${EXTENSION_WORKER_SCHEME}:`
      }
    })
  )
  await writeFile(join(directory, 'sandbox.html'), '<!doctype html><title>Sandbox</title>')
  await writeFile(join(directory, 'regular.html'), '<!doctype html><title>Regular</title>')
  await writeFile(join(directory, 'scripts', 'dependency.js'), 'globalThis.fixtureDependency = 41;')
  await writeFile(
    join(directory, 'scripts', 'background.js'),
    `${
      type === 'module'
        ? '#!/usr/bin/env node\nimport "./dependency.js";'
        : 'importScripts("./dependency.js");'
    }
  (async () => {
    const manifest = chrome.runtime.getManifest();
    const defaults = { nested: [fixtureDependency] };
    const callback = Promise.withResolvers();
    chrome.storage.managed.get(defaults, callback.resolve);
    const promise = chrome.storage.managed.get(defaults);
    defaults.nested.push(42);
    const tabs = await chrome.tabs.query({active: true, currentWindow: true});
    const invalid = Promise.withResolvers();
    chrome.tabs.get(999, () => invalid.resolve(chrome.runtime.lastError?.message));
    const tabId = ${guest.id};
    const foreignId = ${foreign.webContents.id};
    const localId = ${local.webContents.id};
    const targetId = ${JSON.stringify(target.id)};
    const nav = chrome.webNavigation;
    const failure = (promise) => promise.then(() => null, (error) => error.message);
    const waitFor = (event, filter) => {
      const deferred = Promise.withResolvers();
      const listener = (details) => {
        if (details.tabId === tabId && details.frameId === 0) {
          event.removeListener(listener);
          deferred.resolve(details);
        }
      };
      event.addListener(listener, {url: [filter]});
      return deferred.promise;
    };
    const frames = await nav.getAllFrames({tabId});
    const main = frames.find((frame) => frame.frameId === 0);
    const child = frames.find((frame) => frame.frameId !== 0);
    const childById = await nav.getFrame({tabId, frameId: child.frameId});
    const childByDocument = await nav.getFrame({documentId: child.documentId});
    const wrongTab = await nav.getFrame({tabId: foreignId, documentId: child.documentId});
    const fileFrames = await nav.getAllFrames({tabId: localId});
    const foreignFrames = await nav.getAllFrames({tabId: foreignId});
    const fileLanguage = await failure(chrome.tabs.detectLanguage(localId));
    const invalidUpdate = await failure(chrome.tabs.update(tabId, {url: 'javascript:document.title="Unsafe"'}));
    const foreignUpdate = await failure(chrome.tabs.update(foreignId, {muted: true}));
    const wrongHistory = await failure(chrome.tabs.goBack(tabId));
    const language = await chrome.tabs.detectLanguage(tabId);
    let wrongFilterEvents = 0;
    const wrongFilter = () => wrongFilterEvents++;
    nav.onCompleted.addListener(wrongFilter, {url: [{hostEquals: 'never.test'}]});
    const before = waitFor(nav.onBeforeNavigate, {pathEquals: '/navigate'});
    const committed = waitFor(nav.onCommitted, {pathEquals: '/navigate'});
    const dom = waitFor(nav.onDOMContentLoaded, {pathEquals: '/navigate'});
    const done = waitFor(nav.onCompleted, {originAndPathMatches: '^http://127[.]0[.]0[.]1:[0-9]+/navigate$'});
    const observedRequest = Promise.withResolvers();
    const requestListener = (details) => {
      observedRequest.resolve(details);
      chrome.webRequest.onCompleted.removeListener(requestListener);
    };
    chrome.webRequest.onCompleted.addListener(requestListener, {
      urls: ['http://127.0.0.1/navigate'], types: ['main_frame'], tabId
    });
    await chrome.tabs.update(undefined, {url: ${JSON.stringify(`${webOrigin}/navigate`)}, muted: true, selected: true});
    const [started, navigated, domReady, complete] = await Promise.all([before, committed, dom, done]);
    const staleDocument = await nav.getFrame({documentId: main.documentId});
    const muted = (await chrome.tabs.get(tabId)).mutedInfo.muted;
    const back = waitFor(nav.onCompleted, {pathEquals: '/initial'});
    await chrome.tabs.goBack(tabId);
    await back;
    const forward = waitFor(nav.onCompleted, {pathEquals: '/navigate'});
    await chrome.tabs.goForward();
    await forward;
    const reload = waitFor(nav.onCompleted, {pathEquals: '/navigate'});
    await chrome.tabs.reload(undefined, {bypassCache: true});
    const reloaded = await reload;
    const history = waitFor(nav.onHistoryStateUpdated, {pathEquals: '/navigate'});
    const fragment = waitFor(nav.onReferenceFragmentUpdated, {pathEquals: '/navigate'});
    await chrome.tabs.get(tabId);
    console.log('QUIRKY_WORKER_SAME_DOCUMENT');
    const [sameUrl, fragmentUrl] = await Promise.all([history, fragment]);
    nav.onCompleted.removeListener(wrongFilter);

    const self = await chrome.management.getSelf();
    const managed = await chrome.management.get(targetId);
    const disableRefused = await failure(chrome.management.setEnabled(targetId, false));
    const all = await chrome.management.getAll();
    const alreadyEnabled = (await chrome.management.get(targetId)).enabled;
    const selfDisableRefused = await failure(chrome.management.setEnabled(self.id, false));
    const uninstallRefused = await failure(chrome.management.uninstallSelf({showConfirmDialog: false}));
    console.log(${JSON.stringify(reportPrefix)} + JSON.stringify({
      workerUrl: location.href,
      workerManifestPath: manifest.background.service_worker,
      nativePermission: manifest.permissions.includes('nativeMessaging'),
      callback: await callback.promise,
      promise: await promise,
      tabs,
      current: (await chrome.tabs.getCurrent()) ?? null,
      invalid: await invalid.promise,
      lastErrorCleared: chrome.runtime.lastError === undefined,
      shellPreload: typeof globalThis.api,
      node: typeof globalThis.require,
      navigation: {
        main, child, childById, childByDocument, wrongTab, fileFrames, foreignFrames,
        started, navigated, domReady, complete, staleDocument, reloaded, sameUrl, fragmentUrl, wrongFilterEvents,
        webRequest: await observedRequest.promise
      },
      operations: { muted, language, fileLanguage, invalidUpdate, foreignUpdate, wrongHistory },
      management: { self, managed, all, disableRefused, alreadyEnabled, selfDisableRefused, uninstallRefused }
    }));
  })().catch((error) => console.log(${JSON.stringify(reportPrefix)} + JSON.stringify({ error: String(error.stack || error) })));`
  )
  const tabs = [page, local].map((window, index) => ({
    id: window.webContents.id,
    windowId: page.id,
    index,
    active: index === 0,
    status: 'complete' as const,
    audible: false,
    get muted() {
      return window.webContents.isAudioMuted()
    },
    contents: window.webContents,
    guest: window.webContents
  }))
  await profile.prepare(ses, () => ({ currentWindowId: page.id, tabs }))
  await otherProfile.prepare(otherSession, () => ({ currentWindowId: null, tabs: [] }))
  await installTarget(profile, join(root, `${type}-target`), target, 'Managed target')
  await installTarget(otherProfile, join(root, `${type}-foreign-target`), target, 'Foreign target')
  await profile.install(id, directory, metadata)
  const extension = ses.extensions.getExtension(id)
  if (!extension) {
    throw new Error(
      `Chromium did not load ${type} extension: ${JSON.stringify(await profile.list())}`
    )
  }
  const result = await report.promise
  const window = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true } })
  try {
    const rewritten = await readFile(join(extension.path, 'scripts', 'background.js'), 'utf8')
    const shim = /\/(quirky-extension-[\da-f-]+)\/api\.js/.exec(rewritten)?.[0]
    if (!shim) {
      throw new Error('Prepared worker did not load a private shim')
    }
    const shimSource = await readFile(join(extension.path, shim), 'utf8')
    const token = /"token":"([\da-f]{64})"/.exec(shimSource)?.[1]
    if (!token) {
      throw new Error('Prepared shim did not contain a worker credential')
    }
    // Send the same valid credential from every origin so these refusals exercise Chromium
    // provenance, not the independent request schema or token guard.
    const body = JSON.stringify({ token, method: 'tabs.query', args: [{}] })
    const fetchApi =
      `fetch(${JSON.stringify(EXTENSION_WORKER_CALL)}, {method: 'POST', body: ${JSON.stringify(body)}})` +
      `.then(r => r.status, () => 'refused')`
    const path = JSON.stringify(`${origin}${shim}`)
    await window.loadURL(`${origin}/regular.html`)
    const extensionCanReadShim: unknown = await window.webContents.executeJavaScript(
      `fetch(${path}).then(r => r.ok, () => false)`
    )
    const allowed: unknown = await window.webContents.executeJavaScript(fetchApi)
    await window.loadURL(`${origin}/sandbox.html`)
    const opaque: unknown = await window.webContents.executeJavaScript(`(async () => ({
      origin: self.origin,
      result: await ${fetchApi}
    }))()`)
    await window.loadURL(webOrigin)
    const externalCanReadPublic: unknown = await window.webContents.executeJavaScript(
      `fetch(${JSON.stringify(`${origin}/regular.html`)}).then(r => r.ok, () => false)`
    )
    const externalCanReadShim: unknown = await window.webContents.executeJavaScript(
      `fetch(${path}).then(r => r.ok, () => false)`
    )
    const externalApi: unknown = await window.webContents.executeJavaScript(fetchApi)
    return {
      result,
      tabId: guest.id,
      targetId: target.id,
      foreignUnchanged:
        foreign.webContents.getURL() === `${webOrigin}/foreign` &&
        !foreign.webContents.isAudioMuted() &&
        otherSession.extensions.getExtension(target.id)?.name === 'Foreign target',
      extensionCanReadShim,
      allowed,
      externalCanReadPublic,
      externalCanReadShim,
      externalApi,
      opaque,
      hidden: [page, local, foreign, window].every((surface) => !surface.isVisible())
    }
  } finally {
    window.destroy()
    page.destroy()
    local.destroy()
    foreign.destroy()
    await otherProfile.retire()
    await profile.retire()
  }
}

async function run(): Promise<void> {
  await app.whenReady()
  const regex = translateDnrRegex('^https://assets\\.example\\.test/(css|img)/', {
    caseSensitive: true,
    requireCapturing: true
  })
  if (!regex.ok || !regex.regex.flags.includes('l')) {
    throw new Error('Electron cannot run extension URL rules on the linear regexp engine')
  }
  const linearDnrMatch = regex.regex.exec('https://assets.example.test/css/base.css')?.[1]
  const { publicKey, id } = fixtureIdentity()
  const target = fixtureIdentity()
  const ready = Promise.withResolvers<void>()
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html')
    response.end(
      request.url === '/initial'
        ? '<!doctype html><html lang="en-US"><title>Initial</title><iframe src="/child"></iframe>'
        : '<!doctype html><html lang="fr"><title>Web</title>'
    )
  })
  server.once('error', ready.reject)
  server.listen(0, '127.0.0.1', ready.resolve)
  await ready.promise
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Worker probe HTTP server did not bind')
  }
  const webOrigin = `http://127.0.0.1:${address.port}`
  const classic = await exercise('classic', publicKey, id, target, webOrigin)
  const module = await exercise('module', publicKey, id, target, webOrigin)
  await writeFile(
    output,
    JSON.stringify({
      id,
      webOrigin,
      linearDnrMatch,
      classic,
      module,
      defaultHandler: session.defaultSession.protocol.isProtocolHandled(EXTENSION_WORKER_SCHEME)
    })
  )
  app.exit(0)
}

void run().catch(async (error: unknown) => {
  await writeFile(output, JSON.stringify({ error: String(error) }))
  app.exit(1)
})
