import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => {
  const keyring: { select: (() => string) | null } = { select: null }
  return {
    available: vi.fn(async () => true),
    encrypt: vi.fn(async (plain: string) => Buffer.from(`sealed:${plain}`)),
    decrypt: vi.fn(async (ciphertext: Buffer) => ({
      result: ciphertext.toString().slice('sealed:'.length),
      shouldReEncrypt: false
    })),
    keyring
  }
})

vi.mock('electron', () => ({
  safeStorage: {
    isAsyncEncryptionAvailable: storage.available,
    encryptStringAsync: storage.encrypt,
    decryptStringAsync: storage.decrypt,
    get getSelectedStorageBackend() {
      return storage.keyring.select ?? undefined
    }
  }
}))

import { ElectronSecretStore } from './electron-secret-store'

describe('ElectronSecretStore', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    storage.keyring.select = null
  })

  it('can seal after Electron becomes ready without caching the pre-ready refusal', async () => {
    storage.available.mockResolvedValueOnce(false)
    const store = new ElectronSecretStore()

    await expect(store.isEncryptionAvailable()).resolves.toBe(false)
    await expect(store.isEncryptionAvailable()).resolves.toBe(true)
    await expect(store.describeProtectionGap()).resolves.toBeNull()
    await expect(store.decryptString(await store.encryptString('credential'))).resolves.toBe(
      'credential'
    )
  })

  it('waits for cold initialization while independent reads and writes settle by their own result', async () => {
    const ready = Promise.withResolvers<boolean>()
    const read = Promise.withResolvers<{ result: string; shouldReEncrypt: boolean }>()
    const write = Promise.withResolvers<Buffer<ArrayBuffer>>()
    const canary = 'disposable write'
    storage.available.mockImplementationOnce(() => ready.promise)
    storage.available.mockImplementationOnce(() => ready.promise)
    storage.decrypt.mockReturnValueOnce(read.promise)
    storage.encrypt.mockImplementationOnce(() => write.promise)
    const store = new ElectronSecretStore()
    const events: string[] = []
    const opened = store.decryptString(Buffer.from('sealed:original')).then((value) => {
      events.push('read')
      return value
    })
    const saved = store.encryptString(canary).then((value) => {
      events.push('write')
      return value
    })
    const available = store.isEncryptionAvailable().then((value) => {
      events.push('available')
      return value
    })
    const gap = store.describeProtectionGap()

    await Promise.resolve()
    expect(events).toEqual([])
    ready.resolve(true)
    await expect(gap).resolves.toBeNull()
    await expect(available).resolves.toBe(true)
    expect(storage.encrypt.mock.calls.map(([plaintext]) => plaintext)).toEqual([
      canary,
      'Quirky keychain check'
    ])
    write.resolve(Buffer.from('sealed:disposable write'))
    await expect(saved).resolves.toEqual(Buffer.from('sealed:disposable write'))
    expect(events).toEqual(['available', 'write'])
    read.resolve({ result: 'original', shouldReEncrypt: true })
    await expect(opened).resolves.toBe('original')
  })

  it('does not report protection after initialization without a usable OS key', async () => {
    storage.encrypt.mockRejectedValueOnce(new Error('provider unavailable'))
    const store = new ElectronSecretStore()

    await expect(store.isEncryptionAvailable()).resolves.toBe(false)
    await expect(store.describeProtectionGap()).resolves.toMatch(/OS keychain is unavailable/)
  })

  it('rejects the selectable keyring fallback instead of treating it as protection', async () => {
    storage.keyring.select = () => 'basic_text'
    storage.encrypt.mockResolvedValueOnce(Buffer.from('v10-unprotected'))
    storage.encrypt.mockResolvedValueOnce(Buffer.from('v10-unprotected'))
    const store = new ElectronSecretStore()

    await expect(store.isEncryptionAvailable()).resolves.toBe(false)
    await expect(store.describeProtectionGap()).resolves.toMatch(/keyring service/)
    await expect(store.encryptString('credential')).rejects.toThrow('OS keyring was unavailable')
  })

  it('reads existing ciphertext through the async provider and propagates an unavailable key', async () => {
    const store = new ElectronSecretStore()
    const ciphertext = Buffer.from('sealed:credential')
    storage.decrypt.mockRejectedValueOnce(new Error('provider unavailable'))

    await expect(store.decryptString(ciphertext)).rejects.toThrow('provider unavailable')
    await expect(store.decryptString(ciphertext)).resolves.toBe('credential')
  })
})
