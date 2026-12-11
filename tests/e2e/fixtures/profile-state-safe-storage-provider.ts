import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { SecretStore } from '../../../src/shared/secret-store'

const key = randomBytes(32)
const ivLength = 12
const tagLength = 16

export const syncFixtureStore: SecretStore = {
  isEncryptionAvailable: () => true,
  encryptString(plaintext) {
    const iv = randomBytes(ivLength)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
  },
  decryptString(sealed) {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, ivLength))
    decipher.setAuthTag(sealed.subarray(ivLength, ivLength + tagLength))
    return Buffer.concat([
      decipher.update(sealed.subarray(ivLength + tagLength)),
      decipher.final()
    ]).toString('utf8')
  },
  describeProtectionGap: () => null
}

export const provider = { refuseUnseal: false }

// Only the native provider boundary is substituted; no account or machine keychain is consulted.
export const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (plaintext: string) => syncFixtureStore.encryptString(plaintext),
  async decryptStringAsync(sealed: Buffer) {
    if (provider.refuseUnseal) {
      throw new Error('fixture native-provider detail must not enter logs')
    }
    return { result: syncFixtureStore.decryptString(sealed), shouldReEncrypt: false }
  }
}
