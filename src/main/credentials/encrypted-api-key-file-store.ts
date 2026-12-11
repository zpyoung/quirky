import {
  completeSecretOperations,
  getSecretStore,
  waitForSecret,
  type SecretOperation
} from '../../shared/secret-store'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { resolveRuntimeHome } from '../../shared/runtime-home'
import {
  hardenExistingSecureFile,
  isUnreadableError,
  writeSecureFile
} from '../../shared/secure-file'
import type { SecretAtRestProtection } from '../../shared/secret-at-rest-protection'
import { ApiKeyFileUnreadableError } from './api-key-file-unreadable-error'
import { runCredentialFileOperation } from './credential-file-operations'

type EncryptedApiKeyFileStore = {
  /** Where the envelope lives and how it starts, for quirkyd's plaintext migration. */
  envelopeFile: () => { path: string; envelopePrefix: string }
  protection: () => SecretAtRestProtection | null
  has: () => boolean
  save: (key: string) => SecretOperation<void>
  read: () => SecretOperation<string | null>
  clear: () => SecretOperation<void>
}

export function createEncryptedApiKeyFileStore({
  fileName,
  envelopePrefix,
  providerLabel,
  logScope
}: {
  fileName: string
  envelopePrefix: string
  providerLabel: string
  logScope: string
}): EncryptedApiKeyFileStore {
  let cachedApiKey: string | null = null
  let warnedStatusHardenFailure = false

  type ApiKeyEnvelope = {
    kind: 'encrypted' | 'plaintext'
    payload: Buffer
  }

  function getQuirkyDir(): string {
    return join(resolveRuntimeHome(), '.quirky')
  }

  function getApiKeyPath(): string {
    return join(getQuirkyDir(), fileName)
  }

  function encodeApiKeyEnvelope(kind: ApiKeyEnvelope['kind'], payload: Buffer): string {
    return `${envelopePrefix}${kind}:${payload.toString('base64')}`
  }

  function decodeApiKeyEnvelope(raw: Buffer): ApiKeyEnvelope {
    const text = raw.toString('utf8')
    if (!text.startsWith(envelopePrefix)) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    const rest = text.slice(envelopePrefix.length)
    const separator = rest.indexOf(':')
    if (separator === -1) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    const kind = rest.slice(0, separator)
    if (kind !== 'encrypted' && kind !== 'plaintext') {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    return {
      kind,
      payload: Buffer.from(rest.slice(separator + 1), 'base64')
    }
  }

  function* readEnvelope(envelope: ApiKeyEnvelope): Generator<Promise<void>, string> {
    if (envelope.kind === 'plaintext') {
      return envelope.payload.toString('utf8')
    }
    const store = getSecretStore()
    if (!(yield* waitForSecret(store.isEncryptionAvailable()))) {
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
    return yield* waitForSecret(store.decryptString(envelope.payload))
  }

  function has(): boolean {
    const keyPath = getApiKeyPath()
    if (!existsSync(keyPath)) {
      return false
    }
    try {
      hardenExistingSecureFile(keyPath)
    } catch (error) {
      if (!warnedStatusHardenFailure) {
        warnedStatusHardenFailure = true
        console.warn(
          `[${logScope}] Failed to harden ${providerLabel} API key file while checking status`,
          error
        )
      }
    }
    return true
  }

  function protection(): SecretAtRestProtection | null {
    const path = getApiKeyPath()
    if (!existsSync(path)) {
      return null
    }
    try {
      return decodeApiKeyEnvelope(readFileSync(path)).kind === 'plaintext' ? 'plaintext' : 'sealed'
    } catch {
      return null
    }
  }

  function save(key: string): SecretOperation<void> {
    const path = getApiKeyPath()
    return runCredentialFileOperation(path, () => completeSecretOperations(saveKey(path, key)))
  }

  function* saveKey(path: string, key: string): Generator<Promise<void>, void> {
    const trimmed = key.trim()
    if (!trimmed) {
      throw new Error(`${providerLabel} API key is required`)
    }
    const store = getSecretStore()
    if (yield* waitForSecret(store.isEncryptionAvailable())) {
      const sealed = yield* waitForSecret(store.encryptString(trimmed))
      writeSecureFile(path, encodeApiKeyEnvelope('encrypted', sealed), { durable: true })
      cachedApiKey = trimmed
      return
    }
    if (existsSync(path) && protection() !== 'plaintext') {
      throw new Error(
        `${providerLabel} API key could not be stored securely; the previous key was kept`
      )
    }
    console.warn(
      `[${logScope}] safeStorage encryption unavailable — storing ${providerLabel} API key in plaintext`
    )
    writeSecureFile(path, encodeApiKeyEnvelope('plaintext', Buffer.from(trimmed, 'utf8')), {
      durable: true
    })
    cachedApiKey = trimmed
  }

  function read(): SecretOperation<string | null> {
    const path = getApiKeyPath()
    return runCredentialFileOperation(path, () => completeSecretOperations(readKey(path)))
  }

  function* readKey(keyPath: string): Generator<Promise<void>, string | null> {
    if (cachedApiKey !== null) {
      return cachedApiKey
    }
    if (!existsSync(keyPath)) {
      return null
    }
    // Why: permission failures must not be reported as decryption failures.
    try {
      hardenExistingSecureFile(keyPath)
    } catch (error) {
      console.warn(
        `[${logScope}] Failed to harden ${providerLabel} API key file while reading`,
        error
      )
    }
    let raw: Buffer | null = null
    try {
      raw = readFileSync(keyPath)
      const envelope = decodeApiKeyEnvelope(raw)
      cachedApiKey = yield* readEnvelope(envelope)
      return cachedApiKey
    } catch (error) {
      if (raw === null && isUnreadableError(error)) {
        console.warn(`[${logScope}] failed to read API key file`, error)
        throw new ApiKeyFileUnreadableError(`${providerLabel} API key file could not be read`)
      }
      console.error(`[${logScope}] failed to decode/decrypt API key`, error)
      throw new Error(`${providerLabel} API key could not be decrypted`)
    }
  }

  function clear(): SecretOperation<void> {
    const path = getApiKeyPath()
    return runCredentialFileOperation(path, () => {
      rmSync(path, { force: true })
      cachedApiKey = null
    })
  }

  return {
    has,
    save,
    read,
    clear,
    protection,
    envelopeFile: () => ({ path: getApiKeyPath(), envelopePrefix })
  }
}
