import { safeStorage } from 'electron'

let withheldReason: string | null = null

// A headless host cannot answer a Keychain prompt, even off the main thread.
export function withholdSafeStorage(reason: string): void {
  withheldReason ??= reason
}

export function safeStorageWithheldReason(): string | null {
  return withheldReason
}

export class SafeStorageWithheldError extends Error {
  constructor(reason: string) {
    super(`secrets_unavailable: ${reason}`)
    this.name = 'SafeStorageWithheldError'
  }
}

/** `safeStorage` behind the run-wide withhold; use this, never `electron.safeStorage`. */
export const guardedSafeStorage = {
  async isAsyncEncryptionAvailable(): Promise<boolean> {
    return withheldReason === null && safeStorage.isAsyncEncryptionAvailable()
  },
  async encryptStringAsync(plainText: string): Promise<Buffer> {
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    const sealed = await safeStorage.encryptStringAsync(plainText)
    // An async provider may select the built-in key on hosts with a selectable keyring.
    if (
      typeof safeStorage.getSelectedStorageBackend === 'function' &&
      sealed.toString('ascii', 0, 3) === 'v10'
    ) {
      throw new Error('The OS keyring was unavailable for protected storage')
    }
    return sealed
  },
  async decryptStringAsync(cipher: Buffer): Promise<string> {
    if (withheldReason !== null) {
      throw new SafeStorageWithheldError(withheldReason)
    }
    const { result } = await safeStorage.decryptStringAsync(cipher)
    return result
  },
  getSelectedStorageBackend(): string | null {
    if (withheldReason !== null || typeof safeStorage.getSelectedStorageBackend !== 'function') {
      return null
    }
    return safeStorage.getSelectedStorageBackend()
  }
}

/** Test seam: restore the unwithheld state. */
export function resetSafeStorageWithholdForTests(): void {
  withheldReason = null
}
