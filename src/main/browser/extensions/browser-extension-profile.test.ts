import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AtomicSnapshotWriter } from '../../persistence/atomic-snapshot-writer'
import { BrowserExtensionProfile } from './browser-extension-profile'

const id = 'abcdefghijklmnopabcdefghijklmnop'
const metadata = { name: 'Fixture', version: '1.0', permissions: [], hostPermissions: [] }
const readTabs = () => ({ tabs: [], currentWindowId: null })

async function writePackage(directory: string, version: string): Promise<void> {
  await mkdir(directory)
  await writeFile(
    join(directory, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: metadata.name, version })
  )
}

function fakeSession(storage: string, loadVersion?: (version: string) => string) {
  const active = new Map<string, Electron.Extension>()
  return {
    protocol: { handle: vi.fn(), unhandle: vi.fn() },
    extensions: {
      getExtension: (extensionId: string) => active.get(extensionId) ?? null,
      loadExtension: vi.fn(async (path: string) => {
        const { version } = JSON.parse(await readFile(join(path, 'manifest.json'), 'utf8'))
        if (typeof version !== 'string') {
          throw new Error('Fixture manifest has no version')
        }
        const extension = {
          ...metadata,
          id,
          version: loadVersion?.(version) ?? version,
          path,
          url: `chrome-extension://${id}/`,
          dynamicId: id,
          manifest: { manifest_version: 3 }
        }
        active.set(id, extension)
        return extension
      }),
      removeExtension: (extensionId: string) => {
        active.delete(extensionId)
      }
    },
    clearStorageData: vi.fn(async () => {}),
    getStoragePath: () => storage
  }
}

describe('browser extension profile lifecycle', () => {
  let root: string
  let source: string
  let storage: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'quirky-extension-profile-test-'))
    source = join(root, 'test-package')
    storage = join(root, 'main-session')
    await writePackage(source, metadata.version)
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await rm(root, { force: true, recursive: true })
  })

  it('restores only the extensions enabled in the selected profile and unloads when idle', async () => {
    vi.useFakeTimers()
    const primarySession = fakeSession(storage)
    const otherSession = fakeSession(join(root, 'other-session'))
    const primaryRoot = join(root, 'primary-catalog')
    const primary = new BrowserExtensionProfile(
      primaryRoot,
      () => true,
      () => primarySession
    )
    const other = new BrowserExtensionProfile(
      join(root, 'empty-catalog'),
      () => true,
      () => otherSession
    )
    await primary.install(id, source, metadata)
    expect(primarySession.extensions.getExtension(id)).toBeNull()
    const restored = new BrowserExtensionProfile(
      primaryRoot,
      () => true,
      () => primarySession
    )
    await restored.prepare(primarySession, readTabs)
    await other.prepare(otherSession, readTabs)
    expect(primarySession.extensions.getExtension(id)?.name).toBe('Fixture')
    expect(primarySession.extensions.loadExtension).toHaveBeenCalledWith(expect.any(String), {
      allowFileAccess: false
    })
    expect(otherSession.extensions.getExtension(id)).toBeNull()

    const release = restored.retain(primarySession)
    expect(release).not.toBeNull()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(primarySession.extensions.getExtension(id)).not.toBeNull()
    release?.()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(primarySession.extensions.getExtension(id)).toBeNull()
    await restored.prepare(primarySession, readTabs)
    await restored.setEnabled(id, false)
    await restored.retire()
    await other.retire()
  })

  it('never gives a reinstalled extension the settings database left by an open native session', async () => {
    const primaryRoot = join(root, 'primary-catalog')
    const native = fakeSession(storage)
    const primary = new BrowserExtensionProfile(
      primaryRoot,
      () => true,
      () => native
    )
    await primary.install(id, source, metadata)
    await primary.prepare(native, readTabs)
    const settingsDir = join(storage, 'Local Extension Settings', id)
    await mkdir(settingsDir, { recursive: true })
    const savedSettings = join(settingsDir, 'settings')
    await writeFile(savedSettings, 'old extension data')
    await primary.remove(id)
    expect(native.extensions.getExtension(id)).toBeNull()
    expect(await primary.list()).toEqual([])
    await mkdir(source)
    await expect(primary.install(id, source, metadata)).rejects.toThrow('requires a restart')
    expect(await readFile(savedSettings, 'utf8')).toBe('old extension data')

    const nextSession = fakeSession(storage)
    const reopened = new BrowserExtensionProfile(
      primaryRoot,
      () => true,
      () => nextSession
    )
    await reopened.install(id, source, metadata)
    await expect(readFile(savedSettings)).rejects.toMatchObject({ code: 'ENOENT' })
    await reopened.retire()
  })

  it('starts only on admitted routes and removes routed data before a reinstall', async () => {
    const primaryRoot = join(root, 'primary-catalog')
    const partition = `persist:quirky-browser-v1-${'a'.repeat(64)}`
    const local = fakeSession(storage)
    const routeStorage = join(root, 'route-session')
    const route = fakeSession(routeStorage)
    let admitted = false
    const owner = new BrowserExtensionProfile(
      primaryRoot,
      () => true,
      () => local,
      () => route
    )
    await owner.install(id, source, metadata)
    await owner.prepare(route, readTabs, { partition, admitted: () => admitted })
    expect(route.extensions.getExtension(id)).toBeNull()
    admitted = true
    await owner.prepare(route, readTabs, { partition, admitted: () => admitted })
    expect(route.extensions.getExtension(id)?.id).toBe(id)
    expect(local.extensions.getExtension(id)).toBeNull()
    const beforeReload = route.extensions.getExtension(id)
    expect(await owner.reload(id)).toEqual({ installed: true, reloaded: 1, failed: 0 })
    expect(route.extensions.getExtension(id)).not.toBe(beforeReload)
    expect(local.extensions.getExtension(id)).toBeNull()

    const settingsDir = join(routeStorage, 'Local Extension Settings', id)
    await mkdir(settingsDir, { recursive: true })
    const savedSettings = join(settingsDir, 'settings')
    await writeFile(savedSettings, 'route-only data')
    admitted = false
    await owner.detach(route)
    expect(route.extensions.getExtension(id)).toBeNull()
    await owner.remove(id)
    expect(await readFile(savedSettings, 'utf8')).toBe('route-only data')

    const reopened = new BrowserExtensionProfile(
      primaryRoot,
      () => true,
      () => fakeSession(storage),
      () => fakeSession(routeStorage)
    )
    await mkdir(source)
    await reopened.install(id, source, metadata)
    await expect(readFile(savedSettings)).rejects.toMatchObject({ code: 'ENOENT' })
    await reopened.retire()
  })

  it('replaces the admitted runtime only after a matching signed update is approved', async () => {
    const primary = fakeSession(storage)
    const routed = fakeSession(join(root, 'routed-session'))
    const partition = `persist:quirky-browser-v1-${'b'.repeat(64)}`
    const owner = new BrowserExtensionProfile(
      join(root, 'catalog'),
      () => true,
      () => primary,
      () => routed
    )
    await owner.install(id, source, metadata)
    await owner.prepare(primary, readTabs)
    await owner.prepare(routed, readTabs, { partition, admitted: () => true })
    const original = primary.extensions.getExtension(id)
    if (!original) {
      throw new Error('The fixture extension did not load')
    }

    const next = { ...metadata, version: '2.0' }
    await writePackage(source, next.version)
    await expect(owner.install(id, source, next, '0.9')).rejects.toThrow('extension changed')
    expect(primary.extensions.getExtension(id)?.path).toBe(original.path)
    expect(routed.extensions.getExtension(id)?.path).toBe(original.path)
    await owner.install(id, source, next, metadata.version)
    const replaced = primary.extensions.getExtension(id)
    expect(replaced?.path).toEqual(expect.any(String))
    expect(replaced?.path).not.toBe(original.path)
    expect(routed.extensions.getExtension(id)?.path).toBe(replaced?.path)
    await expect(readFile(join(original.path, 'manifest.json'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(await owner.list()).toMatchObject([{ version: '2.0' }])
    await owner.retire()
  })

  it.each([false, true])(
    'keeps a working package when a signed update cannot load (deferred=%s)',
    async (deferred) => {
      const primary = fakeSession(storage)
      const routed = fakeSession(join(root, 'routed-session'))
      const catalog = join(root, 'catalog')
      const owner = new BrowserExtensionProfile(
        catalog,
        () => true,
        () => primary,
        () => routed
      )
      await owner.install(id, source, metadata)
      await owner.prepare(primary, readTabs)
      const original = primary.extensions.getExtension(id)
      if (!original) {
        throw new Error('The fixture extension did not load')
      }
      const next = { ...metadata, version: '2.0' }
      await writePackage(source, next.version)
      if (deferred) {
        await owner.detach(primary)
        await owner.install(id, source, next, metadata.version)
        const restarted = new BrowserExtensionProfile(
          catalog,
          () => true,
          () => primary
        )
        primary.extensions.loadExtension.mockRejectedValueOnce(new Error('Could not load update'))
        await restarted.prepare(primary, readTabs)
        expect(await restarted.list()).toMatchObject([{ version: '1.0', loadFailed: false }])
        expect(primary.extensions.getExtension(id)?.path).toBe(original.path)
        await restarted.retire()
      } else {
        const partition = `persist:quirky-browser-v1-${'d'.repeat(64)}`
        await owner.prepare(routed, readTabs, { partition, admitted: () => true })
        routed.extensions.loadExtension.mockRejectedValueOnce(new Error('Could not load update'))
        await expect(owner.install(id, source, next, metadata.version)).rejects.toThrow(
          'The previous version is still installed'
        )
        expect(await owner.list()).toMatchObject([{ version: '1.0', loadFailed: false }])
        expect(routed.extensions.getExtension(id)?.path).toBe(original.path)
        expect(primary.extensions.getExtension(id)?.path).toBe(original.path)
        await owner.retire()
      }
    }
  )

  it.each(['loaded version mismatch', 'catalog publish failed'] as const)(
    'preserves settings and the durable package when %s',
    async (fault) => {
      const catalog = join(root, 'catalog')
      const catalogFile = join(catalog, 'installed.json')
      const write = vi.spyOn(AtomicSnapshotWriter.prototype, 'write')
      const primary = fakeSession(storage, (version) => {
        if (version === '2.0') {
          if (fault === 'loaded version mismatch') {
            return '9.0'
          }
          write.mockRejectedValueOnce(new Error('Could not publish update metadata'))
        }
        return version
      })
      const owner = new BrowserExtensionProfile(
        catalog,
        () => true,
        () => primary
      )
      await owner.install(id, source, metadata)
      await owner.prepare(primary, readTabs)
      const previous = primary.extensions.getExtension(id)
      if (!previous) {
        throw new Error('The old fixture did not load')
      }
      const before = await readFile(catalogFile, 'utf8')
      const packageName = basename(previous.path)
      const menuSettings = join(catalog, '.menus', packageName)
      const extensionSettings = join(storage, 'Local Extension Settings', id)
      for (const directory of [menuSettings, extensionSettings]) {
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, 'settings'), 'previous settings')
      }
      await writePackage(source, '2.0')

      await expect(
        owner.install(id, source, { ...metadata, version: '2.0' }, metadata.version)
      ).rejects.toThrow('The previous version is still installed')
      expect(await readFile(catalogFile, 'utf8')).toBe(before)
      expect(await owner.list()).toMatchObject([
        { version: '1.0', enabled: true, loadFailed: false }
      ])
      expect(primary.extensions.getExtension(id)?.path).toBe(previous.path)
      const packageDirectories = (await readdir(catalog, { withFileTypes: true })).filter(
        (entry) => entry.isDirectory() && !entry.name.startsWith('.')
      )
      expect(packageDirectories.map(({ name }) => name)).toEqual([packageName])
      for (const directory of [menuSettings, extensionSettings]) {
        expect(await readFile(join(directory, 'settings'), 'utf8')).toBe('previous settings')
      }

      await owner.detach(primary)
      const restarted = new BrowserExtensionProfile(
        catalog,
        () => true,
        () => primary
      )
      await restarted.prepare(primary, readTabs)
      expect(primary.extensions.getExtension(id)?.version).toBe('1.0')
      await restarted.retire()
    }
  )

  it('loads the previous package without attempting a staged candidate when the checkpoint cannot be written', async () => {
    const catalog = join(root, 'catalog')
    const primary = fakeSession(storage)
    const owner = new BrowserExtensionProfile(
      catalog,
      () => true,
      () => primary
    )
    await owner.install(id, source, metadata)
    await writePackage(source, '2.0')
    await owner.install(id, source, { ...metadata, version: '2.0' }, metadata.version)
    const before = await readFile(join(catalog, 'installed.json'), 'utf8')
    vi.spyOn(AtomicSnapshotWriter.prototype, 'write').mockRejectedValueOnce(
      new Error('Could not checkpoint the previous version')
    )

    await owner.prepare(primary, readTabs)
    expect(primary.extensions.loadExtension).toHaveBeenCalledTimes(1)
    expect(primary.extensions.getExtension(id)?.version).toBe('1.0')
    expect(await readFile(join(catalog, 'installed.json'), 'utf8')).toBe(before)
    await owner.retire()
  })

  it('leaves a disabled extension disabled when its staged update fails on enable', async () => {
    const catalog = join(root, 'catalog')
    const primary = fakeSession(storage)
    const owner = new BrowserExtensionProfile(
      catalog,
      () => true,
      () => primary
    )
    await owner.install(id, source, metadata)
    await owner.setEnabled(id, false)
    await owner.prepare(primary, readTabs)
    await writePackage(source, '2.0')
    await owner.install(id, source, { ...metadata, version: '2.0' }, metadata.version)
    primary.extensions.loadExtension.mockRejectedValueOnce(new Error('Could not load update'))

    await expect(owner.setEnabled(id, true)).rejects.toThrow(
      'The previous version is still installed'
    )
    expect(primary.extensions.getExtension(id)).toBeNull()
    expect(await owner.list()).toMatchObject([
      { version: '1.0', enabled: false, loadFailed: false }
    ])
    await owner.setEnabled(id, true)
    expect(primary.extensions.getExtension(id)?.version).toBe('1.0')
    await owner.retire()
  })
})
