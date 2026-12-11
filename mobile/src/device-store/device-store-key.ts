import { AESEncryptionKey, AESKeySize } from 'expo-crypto'
import { withTimeout } from '../../../src/shared/promise-timeout-fallback'

export const DEVICE_STORE_KEY_ITEM = 'quirky.device-store-key.v1'

// Keychain calls can stall behind other keychain work; every store call waits on the key, so bound it.
const KEYCHAIN_TIMEOUT_MS = 5000
const KEYCHAIN_UNAVAILABLE = Symbol('keychain unavailable')

export type DeviceStoreKeychain = {
  read(): Promise<string | null>
  write(hexKey: string): Promise<void>
}

export type DeviceStoreKeyLoad = {
  readonly keychain: DeviceStoreKeychain
  hasStoredValues(): Promise<boolean>
}

type KeyLoadResult =
  | { status: 'ready'; key: AESEncryptionKey }
  | { status: 'unavailable' | 'recovery-required' }

// SecureStore can return null for an unreadable Android alias. Sealed rows rule out minting a replacement.
export async function loadDeviceStoreKey(load: DeviceStoreKeyLoad): Promise<KeyLoadResult> {
  const stored = await withTimeout<string | null | typeof KEYCHAIN_UNAVAILABLE>(
    load.keychain.read(),
    KEYCHAIN_TIMEOUT_MS,
    KEYCHAIN_UNAVAILABLE
  )
  if (stored === KEYCHAIN_UNAVAILABLE) {
    return { status: 'unavailable' }
  }
  if (stored !== null) {
    const imported = await AESEncryptionKey.import(stored, 'hex').catch(() => null)
    if (imported) {
      return { status: 'ready', key: imported }
    }
  }
  try {
    if (await load.hasStoredValues()) {
      return { status: 'recovery-required' }
    }
    const minted = await AESEncryptionKey.generate(AESKeySize.AES256)
    const encoded = await minted.encoded('hex')
    const written = await withTimeout(
      load.keychain.write(encoded).then(() => true),
      KEYCHAIN_TIMEOUT_MS,
      false
    )
    return written ? { status: 'ready', key: minted } : { status: 'unavailable' }
  } catch {
    return { status: 'unavailable' }
  }
}
