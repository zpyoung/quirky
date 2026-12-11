import { afterEach, describe, expect, it, vi } from 'vitest'

const safeStorageMock = vi.hoisted(() => ({
  isEncryptionAvailable: vi.fn(() => true),
  encryptString: vi.fn((value: string) => Buffer.from(`sealed:${value}`)),
  decryptString: vi.fn((cipher: Buffer) => cipher.toString().replace('sealed:', '')),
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
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('passes through until the keychain is withheld', () => {
    expect(guardedSafeStorage.isEncryptionAvailable()).toBe(true)
    expect(guardedSafeStorage.decryptString(guardedSafeStorage.encryptString('token'))).toBe(
      'token'
    )
  })

  it('never reaches the native keychain once withheld', () => {
    withholdSafeStorage('no default keychain')
    withholdSafeStorage('a later reason')

    expect(safeStorageWithheldReason()).toBe('no default keychain')
    expect(guardedSafeStorage.isEncryptionAvailable()).toBe(false)
    expect(() => guardedSafeStorage.encryptString('token')).toThrow('secrets_unavailable')
    expect(() => guardedSafeStorage.decryptString(Buffer.from('x'))).toThrow('secrets_unavailable')
    expect(safeStorageMock.isEncryptionAvailable).not.toHaveBeenCalled()
    expect(safeStorageMock.encryptString).not.toHaveBeenCalled()
  })

  it('withholds asynchronous macOS storage without initializing the Keychain provider', async () => {
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
    withholdSafeStorage('no default keychain')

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

  it('makes the secret store report why secrets are unavailable, without probing', () => {
    withholdSafeStorage('this login has no default macOS keychain')
    const store = new ElectronSecretStore()

    expect(store.isEncryptionAvailable()).toBe(false)
    expect(store.describeProtectionGap()).toContain('this login has no default macOS keychain')
    expect(safeStorageMock.isEncryptionAvailable).not.toHaveBeenCalled()
  })
})
