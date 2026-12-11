import { guardedSafeStorage, safeStorageWithheldReason } from './safe-storage-availability'
import type { AwaitableSecretStore } from '../../shared/secret-store'

/**
 * Electron-backed SecretStore for the desktop app: a pass-through to
 * `electron.safeStorage`, which seals against the OS keychain.
 */
export class ElectronSecretStore implements AwaitableSecretStore {
  private providerReady: Promise<boolean> | undefined

  async isEncryptionAvailable(): Promise<boolean> {
    if (!(await guardedSafeStorage.isAsyncEncryptionAvailable())) {
      return false
    }
    // Native availability means the provider initialized, not that it loaded a key.
    this.providerReady ??= guardedSafeStorage.encryptStringAsync('Quirky keychain check').then(
      () => true,
      () => false
    )
    return this.providerReady
  }

  encryptString(plainText: string): Promise<Buffer> {
    return guardedSafeStorage.encryptStringAsync(plainText)
  }

  decryptString(cipher: Buffer): Promise<string> {
    return guardedSafeStorage.decryptStringAsync(cipher)
  }

  async describeProtectionGap(): Promise<string | null> {
    const withheld = safeStorageWithheldReason()
    if (withheld !== null) {
      return `The OS keychain is unavailable for this run (${withheld}). Start quirky serve from a logged-in desktop session, or unlock the login keychain, to seal secrets.`
    }
    if (await this.isEncryptionAvailable()) {
      return null
    }
    let backend: string | null
    try {
      backend = guardedSafeStorage.getSelectedStorageBackend()
    } catch {
      backend = null
    }
    if (backend === 'basic_text') {
      const desktop = process.env.XDG_CURRENT_DESKTOP?.trim()
      const session = desktop ? ` (XDG_CURRENT_DESKTOP=${desktop})` : ''
      return `Quirky could not tell which keyring service this desktop uses${session}. Start Quirky with --password-store=gnome-libsecret (or --password-store=kwallet6 on KDE) to name one.`
    }
    return backend
      ? 'The OS keyring is unavailable. Install and unlock gnome-keyring or kwallet to seal secrets.'
      : 'The OS keychain is unavailable. Unlock the login keychain to seal secrets.'
  }
}
