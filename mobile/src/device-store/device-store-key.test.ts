import { expect, it, vi } from 'vitest'
import { loadDeviceStoreKey } from './device-store-key'

const { generateKey, importKey } = vi.hoisted(() => ({ generateKey: vi.fn(), importKey: vi.fn() }))
vi.mock('expo-crypto', () => ({
  AESEncryptionKey: { generate: generateKey, import: importKey },
  AESKeySize: { AES256: 256 }
}))

it.each([null, 'invalid'])(
  'leaves sealed drafts recoverable after an ambiguous or corrupt key read (%j)',
  async (initialRead) => {
    const originalKey = { encoded: async () => 'original-key' }
    importKey.mockImplementation(async (encoded: string) => {
      if (encoded !== 'original-key') {
        throw new Error('Unreadable key')
      }
      return originalKey
    })
    const keychain = {
      read: vi
        .fn<() => Promise<string | null>>()
        .mockResolvedValueOnce(initialRead)
        .mockResolvedValue('original-key'),
      write: vi.fn(async () => {})
    }
    const load = { keychain, hasStoredValues: async () => true }

    await expect(loadDeviceStoreKey(load)).resolves.toEqual({ status: 'recovery-required' })
    await expect(loadDeviceStoreKey(load)).resolves.toEqual({ status: 'ready', key: originalKey })
    expect(keychain.write).not.toHaveBeenCalled()
  }
)

it('initializes a fresh store without any sealed data', async () => {
  const minted = { encoded: async () => 'new-key' }
  generateKey.mockResolvedValueOnce(minted)
  let stored: string | null = null
  const keychain = {
    read: async () => stored,
    write: async (key: string) => {
      stored = key
    }
  }

  await expect(
    loadDeviceStoreKey({ keychain, hasStoredValues: async () => false })
  ).resolves.toEqual({
    status: 'ready',
    key: minted
  })
  expect(await keychain.read()).toBe('new-key')
})
