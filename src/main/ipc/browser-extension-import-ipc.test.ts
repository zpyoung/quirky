import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  BrowserDataImportBrowser,
  BrowserDataImportRequest,
  BrowserDataImportResult
} from '../../shared/browser-data-import'
import {
  BROWSER_EXTENSIONS_CHANNEL,
  type BrowserExtensionReply,
  type BrowserExtensionRequest
} from '../../shared/browser-extensions'
import { CHROMIUM_BROWSERS, browserRootPath } from '../browser/browser-cookie-detection-types'
import { BrowserExtensionProfile } from '../browser/extensions/browser-extension-profile'
import { registerBrowserDataImportHandlers } from './browser-data-import-ipc'
import { registerBrowserExtensionHandlers } from './browser-extension-ipc'
import { setTrustedBrowserRendererWebContentsId } from './browser-renderer-trust'

const { channels, download, routeCookies } = vi.hoisted(() => ({
  channels: new Map<string, (...args: unknown[]) => unknown>(),
  download: vi.fn(),
  routeCookies: vi.fn()
}))
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      channels.set(channel, handler),
    removeHandler: (channel: string) => channels.delete(channel)
  }
}))
vi.mock('../browser/browser-cookie-detection', () => ({ detectInstalledBrowsers: async () => [] }))
vi.mock('../browser/browser-client-route-cookie-import', () => ({
  importCookiesIntoClientRoutePartition: routeCookies
}))
vi.mock('../browser/paired-runtime-browser-client-host-runtime', () => ({
  getPairedRuntimeBrowserClientRouteIdentity: () => 'route'
}))
vi.mock('../browser/extensions/browser-extension-sessions', () => ({
  browserExtensionProfileForId: (id: string) =>
    id === 'destination' && destinationCurrent ? destination : null
}))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => temp
}))
vi.mock('../browser/extensions/package/web-store-download', () => ({
  downloadWebStoreCrx: download
}))

const FIRST = 'a'.repeat(32)
const SECOND = 'b'.repeat(32)
const NON_STORE = 'c'.repeat(32)
const OTHER_PROFILE = 'd'.repeat(32)
const NOT_SELECTED = 'e'.repeat(32)
const PROFILE = 'Profile 2'
const CHROME = CHROMIUM_BROWSERS.find(({ family }) => family === 'chrome')!
const UPDATE_URL = 'https://clients2.google.com/service/update2/crx'
const profileCookies = vi.fn()
const load = vi.fn()
const loaded = new Map<string, Electron.Extension>()
const readTabs = () => ({ tabs: [], currentWindowId: null })
const runtime = {
  protocol: { handle: vi.fn(), unhandle: vi.fn() },
  clearStorageData: vi.fn(),
  getStoragePath: () => null,
  extensions: {
    getExtension: (id: string) => loaded.get(id) ?? null,
    loadExtension: load,
    removeExtension: (id: string) => {
      loaded.delete(id)
    }
  }
}
let temp: string
let root: string
let destinationCurrent: boolean
let destination: BrowserExtensionProfile
type RendererFixture = EventEmitter & {
  id: number
  getType: () => string
  isDestroyed: () => boolean
  mainFrame: object
}
let sender: RendererFixture

function createRenderer(id: number): RendererFixture {
  return Object.assign(new EventEmitter(), {
    id,
    getType: () => 'window',
    isDestroyed: () => false,
    mainFrame: {}
  })
}

function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = channels.get(channel)
  if (!handler) {
    throw new Error(`Missing test handler: ${channel}`)
  }
  // SAFETY: The fixture calls the registered in-process implementation of the matching IPC contract.
  return handler(...args) as Promise<T>
}

function discover(event = { sender, senderFrame: sender.mainFrame }, environmentId?: string) {
  return invoke<BrowserDataImportBrowser[] | null>(
    'browser:session:detectDataSources',
    event,
    environmentId,
    true
  )
}

function importData(
  extensions: string[],
  options: Partial<BrowserDataImportRequest> = {},
  event = { sender, senderFrame: sender.mainFrame }
) {
  return invoke<BrowserDataImportResult>('browser:session:importDataFromBrowser', event, {
    browserFamily: 'chrome',
    browserProfile: PROFILE,
    categories: { history: false, cookies: false, extensions },
    destination: { profileId: 'destination' },
    ...options
  })
}

async function batchToken(ids: string[]): Promise<string> {
  const result = await importData(ids)
  if (result.ok && result.extensions?.ok) {
    return result.extensions.token
  }
  throw new Error(`Expected a review batch: ${JSON.stringify(result)}`)
}

function extensionRequest(
  request: BrowserExtensionRequest,
  event = { sender, senderFrame: sender.mainFrame }
) {
  return invoke<BrowserExtensionReply>(BROWSER_EXTENSIONS_CHANNEL, event, request)
}

function storeEntry(name: string, updateUrl = UPDATE_URL) {
  return {
    state: 1,
    location: 1,
    manifest: { name, manifest_version: 3, update_url: updateUrl, permissions: [] }
  }
}

async function writePrefs(
  profile: string,
  settings: Record<string, unknown>,
  file = 'Preferences'
): Promise<void> {
  await mkdir(join(root, profile), { recursive: true })
  await writeFile(join(root, profile, file), JSON.stringify({ extensions: { settings } }))
}

async function writeProfiles(...directories: string[]): Promise<void> {
  await writeFile(
    join(root, 'Local State'),
    JSON.stringify({
      profile: {
        info_cache: Object.fromEntries(
          directories.map((directory) => [directory, { name: directory }])
        )
      }
    })
  )
}

beforeEach(async () => {
  vi.clearAllMocks()
  channels.clear()
  loaded.clear()
  temp = await realpath(await mkdtemp(join(tmpdir(), 'quirky-extension-import-')))
  vi.stubEnv('HOME', temp)
  vi.stubEnv('XDG_CONFIG_HOME', temp)
  root = browserRootPath(CHROME)!
  await writePrefs(PROFILE, {
    [FIRST]: storeEntry('Source first'),
    [SECOND]: storeEntry('Source second'),
    [NON_STORE]: storeEntry('Other store', 'https://example.test/update'),
    [NOT_SELECTED]: storeEntry('Source unselected')
  })
  await writePrefs('Default', { [OTHER_PROFILE]: storeEntry('Different profile') })
  await writeProfiles(PROFILE, 'Default')
  sender = createRenderer(91)
  setTrustedBrowserRendererWebContentsId(sender.id)
  destinationCurrent = true
  destination = new BrowserExtensionProfile(
    join(temp, 'owned', 'profile'),
    () => destinationCurrent,
    () => runtime
  )
  load.mockImplementation(async (path: string) => {
    const manifest = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'))
    const id = manifest.name === 'Signed first' ? FIRST : SECOND
    const extension = {
      id,
      path,
      url: `chrome-extension://${id}/`,
      dynamicId: id,
      name: manifest.name,
      version: manifest.version,
      manifest
    }
    loaded.set(id, extension)
    return extension
  })
  download.mockImplementation(async (id: string) => ({
    publicKey: Buffer.from('developer key fixture'),
    archive: Buffer.from(
      zipSync({
        'manifest.json': Buffer.from(
          JSON.stringify({
            name: id === FIRST ? 'Signed first' : 'Signed second',
            manifest_version: 3,
            version: '1.2',
            permissions: ['tabs'],
            host_permissions: ['https://signed.example/*'],
            optional_permissions: ['storage']
          })
        )
      })
    )
  }))
  registerBrowserDataImportHandlers(profileCookies)
  registerBrowserExtensionHandlers()
})

afterEach(async () => {
  sender.emit('destroyed')
  setTrustedBrowserRendererWebContentsId(null)
  vi.unstubAllEnvs()
  await destination.retire()
  await rm(temp, { recursive: true, force: true })
})

describe('browser data extension import', () => {
  it('discovers extension-only profiles and excludes non-store, disabled, unpacked and unsupported entries', async () => {
    await writePrefs(
      PROFILE,
      {
        [FIRST]: { ...storeEntry('Disabled'), disable_reasons: [1] },
        [SECOND]: { ...storeEntry('Unpacked'), location: 4 },
        [NOT_SELECTED]: { ...storeEntry('Not from Chrome'), from_webstore: false },
        ['f'.repeat(32)]: {
          location: 1,
          manifest: { name: 'Legacy', manifest_version: 2, update_url: UPDATE_URL }
        },
        ['g'.repeat(32)]: {
          location: 1,
          manifest: { name: 'Provenance unknown', manifest_version: 3 }
        },
        ['h'.repeat(32)]: storeEntry(
          'Hostname impersonator',
          'https://clients2.google.com.evil.test/service/update2/crx'
        ),
        ['i'.repeat(32)]: {
          location: 1,
          from_webstore: true,
          manifest: { name: 'Store', manifest_version: 3 }
        }
      },
      'Secure Preferences'
    )
    const found = await discover()
    expect(found?.find(({ family }) => family === 'chrome')?.profiles).toEqual([
      {
        directory: PROFILE,
        name: PROFILE,
        categories: { history: false, cookies: false },
        extensions: [{ id: 'i'.repeat(32), name: 'Store' }]
      },
      {
        directory: 'Default',
        name: 'Default',
        categories: { history: false, cookies: false },
        extensions: [{ id: OTHER_PROFILE, name: 'Different profile' }]
      }
    ])
    expect(await discover(undefined, 'server')).toEqual([])
    expect(download).not.toHaveBeenCalled()
  })

  it.each([
    'non-store',
    'other profile',
    'stale profile',
    'unknown profile',
    'traversal',
    'unknown browser',
    'symlink profile',
    'symlink preferences'
  ])('does not stage packages for a %s selection', async (scenario) => {
    const options: Partial<BrowserDataImportRequest> = {}
    let selected = FIRST
    switch (scenario) {
      case 'non-store':
        selected = NON_STORE
        break
      case 'other profile':
        selected = OTHER_PROFILE
        break
      case 'stale profile':
        expect((await discover())?.[0].profiles[0].extensions).toContainEqual({
          id: FIRST,
          name: 'Source first'
        })
        await writeProfiles('Default')
        break
      case 'unknown profile':
        options.browserProfile = 'Not listed'
        await writePrefs(options.browserProfile, { [FIRST]: storeEntry('Unlisted files') })
        break
      case 'traversal':
        options.browserProfile = '../Profile 2'
        break
      case 'unknown browser':
        options.browserFamily = 'chromium-unknown'
        break
      case 'symlink profile':
        options.browserProfile = 'Linked'
        await symlink(join(root, PROFILE), join(root, options.browserProfile))
        await writeProfiles(PROFILE, options.browserProfile)
        break
      case 'symlink preferences':
        await rm(join(root, PROFILE, 'Preferences'))
        await symlink(join(root, 'Default', 'Preferences'), join(root, PROFILE, 'Preferences'))
        selected = OTHER_PROFILE
        break
    }
    const result = await importData([selected], options)
    expect(result).toMatchObject(
      scenario === 'traversal'
        ? { ok: false }
        : { ok: true, extensions: { ok: false, reason: 'source-changed' } }
    )
    expect(download).not.toHaveBeenCalled()
    expect(await destination.list()).toEqual([])
  })

  it('rejects remote or unknown destination profiles without falling back to the local profile', async () => {
    for (const dest of [
      { profileId: 'missing' },
      { profileId: 'destination', sshTargetId: 'host' },
      { profileId: 'destination', environmentId: 'server' }
    ]) {
      expect(await importData([FIRST], { destination: dest })).toMatchObject({
        ok: true,
        extensions: { ok: false, reason: 'destination-unavailable' }
      })
    }
    expect(download).not.toHaveBeenCalled()
    expect(await destination.list()).toEqual([])
  })

  it('stages only the selected IDs and loads only the individually approved signed package', async () => {
    await destination.prepare(runtime, readTabs)
    const token = await batchToken([FIRST, SECOND])
    expect(await extensionRequest({ kind: 'prepareImport', token, id: NOT_SELECTED })).toEqual({
      ok: false
    })
    expect(download).not.toHaveBeenCalled()
    const first = await extensionRequest({ kind: 'prepareImport', token, id: FIRST })
    expect(first).toMatchObject({
      ok: true,
      approval: {
        name: 'Signed first',
        version: '1.2',
        permissions: ['tabs'],
        hostPermissions: ['https://signed.example/*'],
        optionalPermissions: ['storage']
      }
    })
    if (!first.ok || !('approval' in first)) {
      throw new Error('Expected first approval')
    }
    expect(await extensionRequest({ kind: 'prepareImport', token, id: SECOND })).toEqual({
      ok: false
    })
    expect(await destination.list()).toEqual([])
    expect(load).not.toHaveBeenCalled()
    expect(
      await extensionRequest({ kind: 'approveInstall', token: first.approval.token })
    ).toMatchObject({ ok: true, entries: [{ id: FIRST, enabled: true }] })
    expect(load).toHaveBeenCalledTimes(1)
    expect(await extensionRequest({ kind: 'approveInstall', token: first.approval.token })).toEqual(
      { ok: false }
    )
    const second = await extensionRequest({ kind: 'prepareImport', token, id: SECOND })
    if (!second.ok || !('approval' in second)) {
      throw new Error('Expected separate second approval')
    }
    await extensionRequest({ kind: 'cancelInstall', token: second.approval.token })
    expect(await destination.list()).toMatchObject([{ id: FIRST, name: 'Signed first' }])
    expect(load).toHaveBeenCalledTimes(1)
    expect(profileCookies).not.toHaveBeenCalled()
    expect(routeCookies).not.toHaveBeenCalled()
  })

  it('denies discovery, batch submission and approval to untrusted frames and revokes on navigation', async () => {
    const child = { sender, senderFrame: {} }
    const other = createRenderer(92)
    expect(await discover(child)).toBeNull()
    expect(await importData([FIRST], {}, child)).toMatchObject({ ok: false })
    const token = await batchToken([FIRST])
    expect(
      await extensionRequest(
        { kind: 'prepareImport', token, id: FIRST },
        { sender: other, senderFrame: other.mainFrame }
      )
    ).toEqual({ ok: false })
    const prepared = await extensionRequest({ kind: 'prepareImport', token, id: FIRST })
    if (!prepared.ok || !('approval' in prepared)) {
      throw new Error('Expected approval')
    }
    const approval = { kind: 'approveInstall' as const, token: prepared.approval.token }
    expect(await extensionRequest(approval, child)).toEqual({ ok: false })
    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(await extensionRequest(approval)).toEqual({ ok: false })
    expect(await extensionRequest({ kind: 'prepareImport', token, id: FIRST })).toEqual({
      ok: false
    })
    expect(await destination.list()).toEqual([])
  })

  it('does not download again or re-enable an installed extension', async () => {
    const token = await batchToken([FIRST])
    const prepared = await extensionRequest({ kind: 'prepareImport', token, id: FIRST })
    if (!prepared.ok || !('approval' in prepared)) {
      throw new Error('Expected approval')
    }
    await extensionRequest({ kind: 'approveInstall', token: prepared.approval.token })
    await extensionRequest({
      kind: 'setEnabled',
      profileId: 'destination',
      id: FIRST,
      enabled: false
    })
    const repeat = await batchToken([FIRST])
    expect(await extensionRequest({ kind: 'prepareImport', token: repeat, id: FIRST })).toEqual({
      ok: true,
      alreadyInstalled: true
    })
    expect(download).toHaveBeenCalledTimes(1)
    expect(await destination.list()).toMatchObject([{ id: FIRST, enabled: false }])
  })

  it('cannot approve a staged package after its destination disappears', async () => {
    await destination.prepare(runtime, readTabs)
    const token = await batchToken([FIRST])
    const prepared = await extensionRequest({ kind: 'prepareImport', token, id: FIRST })
    if (!prepared.ok || !('approval' in prepared)) {
      throw new Error('Expected approval')
    }
    destinationCurrent = false
    expect(
      await extensionRequest({ kind: 'approveInstall', token: prepared.approval.token })
    ).toEqual({ ok: false })
    expect(load).not.toHaveBeenCalled()
  })
})
