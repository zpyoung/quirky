import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { app, BrowserWindow, protocol, session } from 'electron'
import { applyBackgroundActivationPolicy } from '../../../window/foreground-activation-policy'
import { BrowserExtensionProfile } from '../browser-extension-profile'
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

async function exercise(
  type: 'classic' | 'module',
  key: Buffer,
  id: string,
  tabId: number,
  webOrigin: string
) {
  const origin = `chrome-extension://${id}`
  const ses = session.fromPartition(`persist:worker-probe-${type}`)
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
      extensionCanReadShim,
      allowed,
      externalCanReadPublic,
      externalCanReadShim,
      externalApi,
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
