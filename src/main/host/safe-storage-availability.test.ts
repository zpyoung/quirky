import { afterEach, describe, expect, it, vi } from 'vitest'

const safeStorageMock = vi.hoisted(() => ({
  isAsyncEncryptionAvailable: vi.fn(async () => true),
  encryptStringAsync: vi.fn(async (value: string) => Buffer.from(`sealed:${value}`)),
  decryptStringAsync: vi.fn(async (cipher: Buffer) => ({
    result: cipher.toString().replace('sealed:', ''),
    shouldReEncrypt: false
  }))
}))
vi.mock('electron', () => ({ safeStorage: safeStorageMock }))

const {
  guardedSafeStorage,
  resetSafeStorageWithholdForTests,
  safeStorageWithheldReason,
  withholdSafeStorage
} = await import('./safe-storage-availability')
const { ElectronSecretStore } = await import('./electron-secret-store')

describe('guardedSafeStorage', () => {
  afterEach(() => {
    resetSafeStorageWithholdForTests()
    vi.clearAllMocks()
  })

  it('round trips a protected value while the provider is usable', async () => {
    await expect(guardedSafeStorage.isAsyncEncryptionAvailable()).resolves.toBe(true)
    const sealed = await guardedSafeStorage.encryptStringAsync('token')
    await expect(guardedSafeStorage.decryptStringAsync(sealed)).resolves.toBe('token')
  })

  it('withholds asynchronous macOS storage without initializing the Keychain provider', async () => {
    withholdSafeStorage('no default keychain')
    withholdSafeStorage('a later reason')
    expect(safeStorageWithheldReason()).toBe('no default keychain')

    await expect(guardedSafeStorage.isAsyncEncryptionAvailable()).resolves.toBe(false)
    await expect(guardedSafeStorage.encryptStringAsync('token')).rejects.toThrow(
      'secrets_unavailable'
    )
    await expect(guardedSafeStorage.decryptStringAsync(Buffer.from('x'))).rejects.toThrow(
      'secrets_unavailable'
    )
    expect(safeStorageMock.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
    expect(safeStorageMock.encryptStringAsync).not.toHaveBeenCalled()
    expect(safeStorageMock.decryptStringAsync).not.toHaveBeenCalled()
  })

  it('makes the secret store report why secrets are unavailable, without probing', async () => {
    withholdSafeStorage('this login has no default macOS keychain')
    const store = new ElectronSecretStore()

    await expect(store.isEncryptionAvailable()).resolves.toBe(false)
    await expect(store.describeProtectionGap()).resolves.toContain(
      'this login has no default macOS keychain'
    )
    expect(safeStorageMock.isAsyncEncryptionAvailable).not.toHaveBeenCalled()
  })
})
