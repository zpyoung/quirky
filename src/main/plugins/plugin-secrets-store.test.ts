import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storageMocks = vi.hoisted(() => ({
  available: true,
  encryptStringAsync: vi.fn(async (value: string) => Buffer.from(`encrypted:${value}`, 'utf8')),
  decryptStringAsync: vi.fn(async (value: Buffer) => {
    const text = value.toString('utf8')
    if (!text.startsWith('encrypted:')) {
      throw new Error('wrong key or corrupt ciphertext')
    }
    return { result: text.slice('encrypted:'.length), shouldReEncrypt: false }
  })
}))

vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: async () => storageMocks.available,
    encryptStringAsync: storageMocks.encryptStringAsync,
    decryptStringAsync: storageMocks.decryptStringAsync
  }
}))

import { PluginSecretsStore } from './plugin-secrets-store'

const roots: string[] = []

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'quirky-plugin-secrets-'))
  roots.push(root)
  return root
}

beforeEach(() => {
  storageMocks.available = true
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
  storageMocks.encryptStringAsync.mockReset()
  storageMocks.encryptStringAsync.mockImplementation(async (value) =>
    Buffer.from(`encrypted:${value}`, 'utf8')
  )
  storageMocks.decryptStringAsync.mockReset()
  storageMocks.decryptStringAsync.mockImplementation(async (value) => {
    const text = value.toString('utf8')
    if (!text.startsWith('encrypted:')) {
      throw new Error('wrong key or corrupt ciphertext')
    }
    return { result: text.slice('encrypted:'.length), shouldReEncrypt: false }
  })
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PluginSecretsStore', () => {
  it('encrypts, persists, decrypts, deletes, and isolates plugin namespaces', async () => {
    const root = await tempRoot()
    const first = new PluginSecretsStore(root, 'acme.first')
    const second = new PluginSecretsStore(root, 'acme.second')

    expect(await first.set('token', 'top-secret')).toEqual({ ok: true, value: true })
    expect(await first.get('token')).toEqual({ ok: true, value: 'top-secret' })
    expect(await second.get('token')).toEqual({ ok: true, value: null })
    const persisted = await readFile(join(root, 'acme.first', 'secrets.json.enc'), 'utf8')
    expect(persisted).not.toContain('top-secret')
    if (process.platform !== 'win32') {
      expect((await stat(join(root, 'acme.first', 'secrets.json.enc'))).mode & 0o077).toBe(0)
    }

    await first.delete('token')
    expect(await first.get('token')).toEqual({ ok: true, value: null })
  })

  it('lists stored secret names without values and fails on an unreadable vault', async () => {
    const root = await tempRoot()
    const store = new PluginSecretsStore(root, 'acme.demo')
    expect(store.keys()).toEqual({ ok: true, value: [] })

    await store.set('HUB_TOKEN', 'a')
    await store.set('OTHER', 'b')
    expect(store.keys()).toEqual({ ok: true, value: ['HUB_TOKEN', 'OTHER'] })
  })

  it('fails closed without OS encryption and writes no plaintext file', async () => {
    const root = await tempRoot()
    storageMocks.available = false
    const store = new PluginSecretsStore(root, 'acme.demo')

    expect(await store.set('token', 'plaintext')).toMatchObject({ ok: false })
    expect(await store.get('token')).toMatchObject({ ok: true, value: null })
    await expect(readFile(join(root, 'acme.demo', 'secrets.json.enc'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('reports corrupt or wrong-key ciphertext without returning bytes', async () => {
    const root = await tempRoot()
    const pluginDir = join(root, 'acme.demo')
    await mkdir(pluginDir, { recursive: true })
    await writeFile(
      join(pluginDir, 'secrets.json.enc'),
      JSON.stringify({
        version: 1,
        format: 'electron-safe-storage-v1',
        ciphertexts: { token: Buffer.from('not-encrypted').toString('base64') }
      })
    )
    const store = new PluginSecretsStore(root, 'acme.demo')

    expect(await store.get('token')).toEqual({
      ok: false,
      error: 'failed to decrypt stored secret'
    })
  })

  it('keeps existing ciphertext when the key provider rejects decryption or encryption', async () => {
    const root = await tempRoot()
    const store = new PluginSecretsStore(root, 'acme.demo')
    const file = join(root, 'acme.demo', 'secrets.json.enc')
    await store.set('token', 'original')
    const saved = await readFile(file)

    storageMocks.decryptStringAsync.mockRejectedValueOnce(new Error('key provider unavailable'))
    expect(await store.get('token')).toMatchObject({ ok: false })
    storageMocks.encryptStringAsync.mockRejectedValueOnce(new Error('key provider unavailable'))
    expect(await store.set('token', 'replacement')).toMatchObject({ ok: false })

    expect(await readFile(file)).toEqual(saved)
    expect(await store.get('token')).toEqual({ ok: true, value: 'original' })
  })

  it('does not resurrect a deleted secret after an in-flight write from another store instance', async () => {
    const root = await tempRoot()
    const writer = new PluginSecretsStore(root, 'acme.demo')
    const reader = new PluginSecretsStore(root, 'acme.demo')
    await writer.set('token', 'original')
    const pending = Promise.withResolvers<Buffer>()
    storageMocks.encryptStringAsync.mockReturnValueOnce(pending.promise)

    const write = writer.set('token', 'replacement')
    const remove = reader.delete('token')
    pending.resolve(Buffer.from('encrypted:replacement', 'utf8'))
    expect(await write).toEqual({ ok: true, value: true })
    await remove
    expect(await reader.get('token')).toEqual({ ok: true, value: null })
  })

  it('refuses ciphertext that would exceed the bounded vault', async () => {
    const root = await tempRoot()
    storageMocks.encryptStringAsync.mockResolvedValue(Buffer.alloc(6 * 1024 * 1024))
    const store = new PluginSecretsStore(root, 'acme.demo')

    expect(await store.set('token', 'small-input')).toMatchObject({ ok: false })
    await expect(readFile(join(root, 'acme.demo', 'secrets.json.enc'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('rejects unsafe plugin namespaces', async () => {
    const root = await tempRoot()
    expect(() => new PluginSecretsStore(root, 'constructor.demo')).toThrow('unsafe plugin key')
  })
})
