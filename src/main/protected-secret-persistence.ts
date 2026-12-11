import {
  getSecretStore,
  mapSecretOperation,
  recoverSecretOperation,
  type AwaitableSecretStore,
  type SecretOperation
} from '../shared/secret-store'

export const PROTECTED_SECRET_SLOT = {
  opencodeSessionCookie: 'settings.opencodeSessionCookie',
  httpProxyUrl: 'settings.httpProxyUrl',
  browserKagiSessionLink: 'ui.browserKagiSessionLink'
} as const

export function sshPtyOwnerLeaseSecretSlot(targetId: string): string {
  return `sshPtyConsumerRecoveries.ownerLease:${targetId}`
}

export type ProtectedSecretDecryption = {
  plaintext: string
  status: 'decrypted' | 'failed' | 'unavailable'
}

export type ProtectedSecretRetentionUpdate = {
  slot: string
  blob: string | null
  plaintext: string
  epoch: symbol
}

export type LegacyPlaintextValidator = (value: string) => boolean

export type ProtectedSecretEncryption = {
  blob: string
  degraded: boolean
  hashValue?: string
  retentionUpdate?: ProtectedSecretRetentionUpdate
}

// Preserve prior ciphertext or omit a new secret so unrelated state can still save safely.
export class ProtectedSecretPersistence {
  private readonly retainedBlobs = new Map<string, string>()
  private readonly retainedPlaintexts = new Map<string, string>()
  private readonly sealedSlots = new Set<string>()
  private readonly pendingEncryption = new Set<string>()
  private readonly retentionEpochs = new Map<string, symbol>()

  hasPendingEncryption(): boolean {
    return this.pendingEncryption.size > 0
  }

  removeRetainedBlob(slot: string): void {
    this.retentionEpochs.delete(slot)
    this.retainedBlobs.delete(slot)
    this.retainedPlaintexts.delete(slot)
    this.sealedSlots.delete(slot)
    this.pendingEncryption.delete(slot)
  }

  /** Parks ciphertext without allowing an earlier pending write to replace it. */
  retainSealed(slot: string, blob: string): void {
    this.removeRetainedBlob(slot)
    this.retainedBlobs.set(slot, blob)
    this.sealedSlots.add(slot)
  }

  sealedBlob(slot: string): string | null {
    return this.sealedSlots.has(slot) ? (this.retainedBlobs.get(slot) ?? null) : null
  }

  isSealed(slot: string, value: string): boolean {
    return this.sealedSlots.has(slot) && this.retainedBlobs.get(slot) === value
  }

  commitRetentionUpdates(updates: readonly ProtectedSecretRetentionUpdate[]): void {
    for (const update of updates) {
      // A delayed save must not overwrite a newer secret decision.
      if (this.retentionEpochs.get(update.slot) !== update.epoch) {
        continue
      }
      this.retentionEpochs.delete(update.slot)
      this.pendingEncryption.delete(update.slot)
      if (update.blob === null) {
        this.removeRetainedBlob(update.slot)
      } else {
        this.retainedBlobs.set(update.slot, update.blob)
        this.retainedPlaintexts.set(update.slot, update.plaintext)
        this.sealedSlots.delete(update.slot)
      }
    }
  }

  encrypt(
    slot: string,
    plaintext: string,
    {
      requireStrongProtection = false,
      reuseCommitted = false
    }: { requireStrongProtection?: boolean; reuseCommitted?: boolean } = {}
  ): SecretOperation<ProtectedSecretEncryption> {
    this.retentionEpochs.delete(slot)
    const retained = this.retainedBlobs.get(slot) ?? ''
    if (!plaintext && !retained) {
      return {
        blob: '',
        degraded: false,
        ...(this.pendingEncryption.has(slot)
          ? { retentionUpdate: this.prepareRetentionUpdate(slot, null, '') }
          : {})
      }
    }
    if (requireStrongProtection && !plaintext && !this.sealedSlots.has(slot)) {
      return {
        blob: '',
        degraded: false,
        retentionUpdate: this.prepareRetentionUpdate(slot, null, '')
      }
    }
    const epoch = Symbol()
    this.retentionEpochs.set(slot, epoch)
    const store = getSecretStore()
    return mapSecretOperation<boolean, ProtectedSecretEncryption>(
      this.encryptionAvailable(store, requireStrongProtection),
      (available) => {
        if (!available) {
          if (
            this.retentionEpochs.get(slot) === epoch &&
            !this.isSealed(slot, plaintext) &&
            (plaintext || !this.sealedSlots.has(slot))
          ) {
            this.pendingEncryption.add(slot)
          }
          return {
            blob: retained,
            degraded: true,
            ...(!plaintext && retained ? { hashValue: retained } : {})
          }
        }
        if (this.isSealed(slot, plaintext) || (!plaintext && this.sealedSlots.has(slot))) {
          return { blob: retained, degraded: false, hashValue: retained }
        }
        if (!plaintext) {
          return {
            blob: '',
            degraded: false,
            retentionUpdate: { slot, blob: null, plaintext: '', epoch }
          }
        }
        if (reuseCommitted && this.retainedPlaintexts.get(slot) === plaintext) {
          return { blob: retained, degraded: false }
        }
        return recoverSecretOperation<Buffer, ProtectedSecretEncryption>(
          () => store.encryptString(plaintext),
          (cipher) => {
            const blob = cipher.toString('base64')
            return {
              blob,
              degraded: false,
              retentionUpdate: { slot, blob, plaintext, epoch }
            }
          },
          () => {
            if (this.retentionEpochs.get(slot) === epoch) {
              this.pendingEncryption.add(slot)
            }
            console.error('[persistence] Encryption failed; retaining the prior protected value.')
            return { blob: retained, degraded: true }
          }
        )
      }
    )
  }

  decrypt(
    slot: string,
    ciphertext: string,
    isLegacyPlaintext?: LegacyPlaintextValidator
  ): SecretOperation<string> {
    return mapSecretOperation(
      this.decryptWithStatus(slot, ciphertext, isLegacyPlaintext),
      ({ plaintext }) => plaintext
    )
  }

  decryptWithStatus(
    slot: string,
    ciphertext: string,
    isLegacyPlaintext?: LegacyPlaintextValidator,
    requireStrongProtection = false
  ): SecretOperation<ProtectedSecretDecryption> {
    this.retentionEpochs.delete(slot)
    this.retainedPlaintexts.delete(slot)
    if (!ciphertext) {
      this.removeRetainedBlob(slot)
      return { plaintext: '', status: 'decrypted' }
    }
    this.retainedBlobs.set(slot, ciphertext)
    return mapSecretOperation(
      this.readSealed(ciphertext, isLegacyPlaintext, requireStrongProtection),
      (result) => {
        if (result.status === 'decrypted' || result.plaintext) {
          this.sealedSlots.delete(slot)
        } else {
          this.sealedSlots.add(slot)
        }
        return result
      }
    )
  }

  /** Looks at existing ciphertext without releasing its retained slot. */
  readSealed(
    ciphertext: string,
    isLegacyPlaintext?: LegacyPlaintextValidator,
    requireStrongProtection = false
  ): SecretOperation<ProtectedSecretDecryption> {
    const store = getSecretStore()
    return mapSecretOperation<boolean, ProtectedSecretDecryption>(
      this.encryptionAvailable(store, requireStrongProtection),
      (available) => {
        if (!available) {
          return { plaintext: '', status: 'unavailable' }
        }
        return recoverSecretOperation<string, ProtectedSecretDecryption>(
          () => store.decryptString(Buffer.from(ciphertext, 'base64')),
          (plaintext) => ({ plaintext, status: 'decrypted' }),
          () => {
            if (isLegacyPlaintext?.(ciphertext)) {
              console.warn('[persistence] secret decryption failed; accepting legacy plaintext.')
              return { plaintext: ciphertext, status: 'failed' }
            }
            console.warn(
              '[persistence] secret decryption failed; retaining the protected value without exposing it.'
            )
            return { plaintext: '', status: 'failed' }
          }
        )
      }
    )
  }

  private prepareRetentionUpdate(
    slot: string,
    blob: string | null,
    plaintext: string
  ): ProtectedSecretRetentionUpdate {
    const epoch = Symbol()
    this.retentionEpochs.set(slot, epoch)
    return { slot, blob, plaintext, epoch }
  }

  private encryptionAvailable(
    store: AwaitableSecretStore,
    requireStrongProtection: boolean
  ): SecretOperation<boolean> {
    const failed = (): false => {
      console.warn('[persistence] secret store availability check failed.')
      return false
    }
    return recoverSecretOperation(
      () => store.isEncryptionAvailable(),
      (available) =>
        available &&
        (!requireStrongProtection ||
          recoverSecretOperation(
            () => store.describeProtectionGap(),
            (gap) => gap === null,
            failed
          )),
      failed
    )
  }
}
