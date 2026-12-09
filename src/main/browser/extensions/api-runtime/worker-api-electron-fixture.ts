import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { app, BrowserWindow, protocol, session, type WebContents } from 'electron'
import { BROWSER_EXTENSION_ACTION_CAPABILITY } from '../../../../shared/browser-extension-surfaces'
import { applyBackgroundActivationPolicy } from '../../../window/foreground-activation-policy'
import { BrowserExtensionProfile } from '../browser-extension-profile'
import {
  attachBrowserExtensionSurface,
  claimBrowserExtensionSurface,
  grantBrowserExtensionSurface
} from '../browser-extension-surface-admission'
import {
  EXTENSION_WORKER_CALL,
  EXTENSION_WORKER_CUSTOM_SCHEME,
  EXTENSION_WORKER_SCHEME
} from './worker-protocol'

const root = __dirname
const output = join(root, 'result.json')
const reportPrefix = 'QUIRKY_WORKER_RESULT '
const actionPreload = join(root, 'action-preload.cjs')
const capabilityType = `typeof globalThis[${JSON.stringify(BROWSER_EXTENSION_ACTION_CAPABILITY)}]`

protocol.registerSchemesAsPrivileged([EXTENSION_WORKER_CUSTOM_SCHEME])
applyBackgroundActivationPolicy()
// The fixture opens and destroys two independent hidden windows in sequence.
app.on('window-all-closed', () => {})

async function exerciseActionSurface(
  page: WebContents,
  extension: Electron.Extension,
  partition: string
) {
  const host = new BrowserWindow({ show: false, webPreferences: { webviewTag: true } })
  try {
    const attached = Promise.withResolvers<WebContents>()
    host.webContents.on('will-attach-webview', (event, prefs, params) => {
      if (
        !claimBrowserExtensionSurface({
          host: host.webContents,
          partition: prefs.partition ?? '',
          url: params.src
        })
      ) {
        event.preventDefault()
        return
      }
      delete params.src
      prefs.preload = actionPreload
      prefs.sandbox = true
      prefs.contextIsolation = true
    })
    host.webContents.on('did-attach-webview', (_event, guest) => {
      if (attachBrowserExtensionSurface(guest, () => ({ currentWindowId: null, tabs: [] }))) {
        attached.resolve(guest)
      }
    })
    await host.loadURL('data:text/html,<!doctype html><body></body>')
    const ready = Promise.withResolvers<boolean>()
    const surface = grantBrowserExtensionSurface({
      host: host.webContents,
      page,
      extension,
      partition,
      url: `chrome-extension://${extension.id}/regular.html`,
      onResult: ready.resolve
    })
    const wrongHost = claimBrowserExtensionSurface({ ...surface, host: page })
    const wrongPartition = claimBrowserExtensionSurface({
      ...surface,
      host: host.webContents,
      partition: 'persist:other-profile'
    })
    await host.webContents.executeJavaScript(`(() => {
      const guest = document.createElement('webview');
      guest.setAttribute('partition', ${JSON.stringify(surface.partition)});
      guest.setAttribute('src', ${JSON.stringify(surface.url)});
      document.body.appendChild(guest);
    })()`)
    if (!(await ready.promise)) {
      throw new Error('The extension action grant did not load')
    }
    const guest = await attached.promise
    const action: unknown = await guest.executeJavaScript(`(async () => {
      const title = await chrome.action.getTitle();
      const result = Promise.withResolvers();
      chrome.action.getPopup(result.resolve);
      const popup = await result.promise;
      await chrome.action.setTitle({ title: 'Document title' });
      return {title, popup, updated: await chrome.action.getTitle(),
        shell: typeof window.api, node: typeof window.require};
    })()`)
    const reuse = claimBrowserExtensionSurface({ ...surface, host: host.webContents })
    return { wrongHost, wrongPartition, reuse, action, sameSession: guest.session === page.session }
  } finally {
    host.destroy()
  }
}

async function exercise(
  type: 'classic' | 'module',
  key: Buffer,
  id: string,
  tabId: number,
  webOrigin: string
) {
  const origin = `chrome-extension://${id}`
  const partition = `persist:worker-probe-${type}`
  const ses = session.fromPartition(partition)
  const directory = join(root, type)
  await mkdir(join(directory, 'scripts'), { recursive: true, mode: 0o700 })
  const report = Promise.withResolvers<unknown>()
  ses.serviceWorkers.on('console-message', (_event, details) => {
    if (details.message.startsWith(reportPrefix)) {
      const value: unknown = JSON.parse(details.message.slice(reportPrefix.length))
      report.resolve(value)
    }
  })
  const metadata = {
    name: `Worker ${type}`,
    version: '1.0',
    permissions: ['storage', 'nativeMessaging'],
    hostPermissions: ['https://example.test/*']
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
      action: { default_title: 'Manifest title', default_popup: '/regular.html' },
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
    const actionTitle = await chrome.action.getTitle();
    await chrome.action.setTitle({title: 'Worker title', tabId: null});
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
      actionTitle,
      shellPreload: typeof globalThis.api,
      node: typeof globalThis.require
    }));
  })().catch((error) => console.log(${JSON.stringify(reportPrefix)} + JSON.stringify({ error: String(error.stack || error) })));`
  )
  const profile = new BrowserExtensionProfile(
    join(root, `profile-${type}`),
    () => true,
    () => ses
  )
  await profile.prepare(ses, () => ({
    currentWindowId: 3,
    tabs: [
      {
        id: tabId,
        windowId: 3,
        index: 0,
        active: true,
        status: 'complete',
        audible: false,
        muted: false,
        contents: { getURL: () => `https://example.test/${type}`, getTitle: () => type }
      }
    ]
  }))
  await profile.install(id, directory, metadata)
  const extension = ses.extensions.getExtension(id)
  if (!extension) {
    throw new Error(
      `Chromium did not load ${type} extension: ${JSON.stringify(await profile.list())}`
    )
  }
  const result = await report.promise
  const window = new BrowserWindow({
    show: false,
    webPreferences: { session: ses, sandbox: true, preload: actionPreload }
  })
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
    const ungranted: unknown = await window.webContents.executeJavaScript(
      `chrome.action.getTitle().then(() => false, () => true)`
    )
    const actionSurface = await exerciseActionSurface(window.webContents, extension, partition)
    await window.loadURL(`${origin}/sandbox.html`)
    const opaque: unknown = await window.webContents.executeJavaScript(`(async () => ({
      origin: self.origin,
      capability: ${capabilityType},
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
    const externalCapability: unknown = await window.webContents.executeJavaScript(capabilityType)
    return {
      result,
      extensionCanReadShim,
      allowed,
      externalCanReadPublic,
      externalCanReadShim,
      externalApi,
      externalCapability,
      actionSurface,
      ungranted,
      opaque,
      hidden: !window.isVisible()
    }
  } finally {
    window.destroy()
    await profile.retire()
  }
}

async function run(): Promise<void> {
  await app.whenReady()
  const { publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' }
  })
  const hex = createHash('sha256').update(publicKey).digest('hex').slice(0, 32)
  const id = [...hex].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('')
  const ready = Promise.withResolvers<void>()
  const server = createServer((_request, response) =>
    response.end('<!doctype html><title>Web</title>')
  )
  server.once('error', ready.reject)
  server.listen(0, '127.0.0.1', ready.resolve)
  await ready.promise
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Worker probe HTTP server did not bind')
  }
  const webOrigin = `http://127.0.0.1:${address.port}`
  const classic = await exercise('classic', publicKey, id, 17, webOrigin)
  const module = await exercise('module', publicKey, id, 18, webOrigin)
  await writeFile(
    output,
    JSON.stringify({
      id,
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
