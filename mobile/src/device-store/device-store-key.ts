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
  wipeAllValues(): Promise<void>
}

// Null means unavailable (a locked phone, a transient keystore error): nothing is deleted and the caller
// retries on the next foreground. A missing key while files exist means the key is lost (Android alias
// fault, restored backup, reinstall that kept files): those files can never open again, so wipe and remint.
export async function loadDeviceStoreKey(
  load: DeviceStoreKeyLoad
): Promise<AESEncryptionKey | null> {
  const stored = await withTimeout<string | null | typeof KEYCHAIN_UNAVAILABLE>(
    load.keychain.read(),
    KEYCHAIN_TIMEOUT_MS,
    KEYCHAIN_UNAVAILABLE
  )
  if (stored === KEYCHAIN_UNAVAILABLE) {
    return null
  }
  if (stored !== null) {
    const imported = await AESEncryptionKey.import(stored, 'hex').catch(() => null)
    if (imported) {
      return imported
    }
  }
  try {
    if (await load.hasStoredValues()) {
      await load.wipeAllValues()
    }
    const minted = await AESEncryptionKey.generate(AESKeySize.AES256)
    const encoded = await minted.encoded('hex')
    const written = await withTimeout(
      load.keychain.write(encoded).then(() => true),
      KEYCHAIN_TIMEOUT_MS,
      false
    )
    return written ? minted : null
  } catch {
    return null
  }
}
