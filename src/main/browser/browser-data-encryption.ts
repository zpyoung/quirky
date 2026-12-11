import { getSecretStore, hasSecretStore } from '../../shared/secret-store'

export const BROWSER_IMPORT_ENCRYPTION_UNAVAILABLE =
  'Browser data could not be imported because secure storage is unavailable. Unlock your keychain and try again.'

export async function canProtectBrowserData(): Promise<boolean> {
  try {
    if (!hasSecretStore()) {
      return false
    }
    const store = getSecretStore()
    return (await store.isEncryptionAvailable()) && (await store.describeProtectionGap()) === null
  } catch {
    return false
  }
}
