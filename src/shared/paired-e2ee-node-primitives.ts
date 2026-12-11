import { createCipheriv, createDecipheriv } from 'node:crypto'
import nacl from 'tweetnacl'
import {
  decrypt,
  decryptBytes,
  deriveSharedKey,
  encrypt,
  encryptBytes,
  generateKeyPair,
  publicKeyFromBase64,
  publicKeyToBase64
} from './e2ee-crypto'
import { deriveMobileE2EEV2KeySchedule } from './mobile-e2ee-v2-node-key-schedule'
import type { PairedE2EEPrimitives } from './paired-e2ee-primitives'
import {
  E2EE_V2_AES_GCM_IV_BYTES,
  E2EE_V2_AES_GCM_TAG_BYTES,
  type E2EEV2Aes256Gcm
} from './mobile-e2ee-v2-framing'

const aesGcmPayloadOffset = E2EE_V2_AES_GCM_IV_BYTES + E2EE_V2_AES_GCM_TAG_BYTES

export const NODE_E2EE_V2_AES256GCM: E2EEV2Aes256Gcm = {
  seal: (payload, iv, key, aad) => {
    const cipher = createCipheriv('aes-256-gcm', key, iv, {
      authTagLength: E2EE_V2_AES_GCM_TAG_BYTES
    })
    cipher.setAAD(aad)
    const ciphertext = cipher.update(payload)
    cipher.final()
    const frame = new Uint8Array(aesGcmPayloadOffset + ciphertext.length)
    frame.set(iv)
    frame.set(cipher.getAuthTag(), E2EE_V2_AES_GCM_IV_BYTES)
    frame.set(ciphertext, aesGcmPayloadOffset)
    return frame
  },
  open: (frame, iv, key, aad) => {
    const decipher = createDecipheriv('aes-256-gcm', key, iv, {
      authTagLength: E2EE_V2_AES_GCM_TAG_BYTES
    })
    decipher.setAAD(aad)
    decipher.setAuthTag(frame.subarray(E2EE_V2_AES_GCM_IV_BYTES, aesGcmPayloadOffset))
    const plaintext = decipher.update(frame.subarray(aesGcmPayloadOffset))
    try {
      decipher.final()
    } catch {
      return null
    }
    return plaintext
  }
}

export const NODE_PAIRED_E2EE_PRIMITIVES: PairedE2EEPrimitives = {
  generateKeyPair,
  deriveSharedKey,
  randomBytes: (length) => nacl.randomBytes(length),
  encodeBase64: (bytes) => Buffer.from(bytes).toString('base64'),
  decodeBase64: (value) => Uint8Array.from(Buffer.from(value, 'base64')),
  publicKeyFromBase64,
  publicKeyToBase64,
  sealLegacyText: encrypt,
  openLegacyText: decrypt,
  sealLegacyBinary: encryptBytes,
  openLegacyBinary: decryptBytes,
  aes256Gcm: NODE_E2EE_V2_AES256GCM,
  deriveV2KeySchedule: deriveMobileE2EEV2KeySchedule
}
