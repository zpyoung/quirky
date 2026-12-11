import {
  completeSecretOperations,
  getSecretStore,
  waitForSecret,
  type SecretOperation
} from '../../shared/secret-store'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { resolveRuntimeHome } from '../../shared/runtime-home'
import { hardenExistingSecureFile, writeSecureFile } from '../../shared/secure-file'
import type { SecretAtRestProtection } from '../../shared/secret-at-rest-protection'
import { runCredentialFileOperation } from '../credentials/credential-file-operations'

const ZCODE_PLAN_API_KEY_FILE = 'zcode-plan-api-key.enc'
export const API_KEY_ENVELOPE_PREFIX = 'quirky-zcode-plan-api-key:v1:'
let cachedZcodePlanApiKey: string | null = null
let warnedZcodePlanApiKeyStatusHardenFailure = false

type ZcodePlanApiKeyEnvelope = {
  kind: 'encrypted' | 'plaintext'
  payload: Buffer
}

export function getZcodePlanApiKeyPath(): string {
  return join(resolveRuntimeHome(), '.quirky', ZCODE_PLAN_API_KEY_FILE)
}

function encodeApiKeyEnvelope(kind: ZcodePlanApiKeyEnvelope['kind'], payload: Buffer): string {
  return `${API_KEY_ENVELOPE_PREFIX}${kind}:${payload.toString('base64')}`
}

function decodeApiKeyEnvelope(raw: Buffer): ZcodePlanApiKeyEnvelope {
  const text = raw.toString('utf8')
  if (!text.startsWith(API_KEY_ENVELOPE_PREFIX)) {
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
  const rest = text.slice(API_KEY_ENVELOPE_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator === -1) {
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
  const kind = rest.slice(0, separator)
  if (kind !== 'encrypted' && kind !== 'plaintext') {
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
  return {
    kind,
    payload: Buffer.from(rest.slice(separator + 1), 'base64')
  }
}

function* readEnvelope(envelope: ZcodePlanApiKeyEnvelope): Generator<Promise<void>, string> {
  if (envelope.kind === 'plaintext') {
    return envelope.payload.toString('utf8')
  }
  const store = getSecretStore()
  if (!(yield* waitForSecret(store.isEncryptionAvailable()))) {
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
  return yield* waitForSecret(store.decryptString(envelope.payload))
}

export function hasZcodePlanApiKey(): boolean {
  const keyPath = getZcodePlanApiKeyPath()
  if (!existsSync(keyPath)) {
    return false
  }
  try {
    hardenExistingSecureFile(keyPath)
  } catch (error) {
    if (!warnedZcodePlanApiKeyStatusHardenFailure) {
      warnedZcodePlanApiKeyStatusHardenFailure = true
      console.warn(
        '[zcode] Failed to harden GLM Coding Plan API key file while checking status',
        error
      )
    }
  }
  return true
}

export function getZcodePlanApiKeyProtection(): SecretAtRestProtection | null {
  const keyPath = getZcodePlanApiKeyPath()
  if (!existsSync(keyPath)) {
    return null
  }
  try {
    return decodeApiKeyEnvelope(readFileSync(keyPath)).kind === 'plaintext' ? 'plaintext' : 'sealed'
  } catch {
    return null
  }
}

function rollbackPlaintextEnvelope(
  keyPath: string,
  attemptedEnvelope: string,
  previousEnvelope: Buffer | null
): void {
  const attempted = Buffer.from(attemptedEnvelope, 'utf8')
  try {
    if (!readFileSync(keyPath).equals(attempted)) {
      return
    }
    if (previousEnvelope) {
      try {
        writeSecureFile(keyPath, previousEnvelope.toString('utf8'), {
          shouldPublish: () => readFileSync(keyPath).equals(attempted)
        })
      } catch {
        // A failed restore may already have published the previous envelope.
      }
    }
    const currentEnvelope = readFileSync(keyPath)
    if (
      currentEnvelope.equals(attempted) &&
      (!previousEnvelope || !currentEnvelope.equals(previousEnvelope))
    ) {
      rmSync(keyPath, { force: true })
    }
  } catch {
    // Unreadable current bytes do not establish ownership of the rejected write.
  }
}

export function saveZcodePlanApiKey(key: string): SecretOperation<void> {
  const path = getZcodePlanApiKeyPath()
  return runCredentialFileOperation(path, () => completeSecretOperations(saveKey(path, key)))
}

function* saveKey(keyPath: string, key: string): Generator<Promise<void>, void> {
  const trimmed = key.trim()
  if (!trimmed) {
    throw new Error('GLM Coding Plan API key is required')
  }
  if (/[\r\n]/.test(trimmed)) {
    throw new Error('GLM Coding Plan API key must be a single line')
  }
  const store = getSecretStore()
  if (yield* waitForSecret(store.isEncryptionAvailable())) {
    const sealed = yield* waitForSecret(store.encryptString(trimmed))
    writeSecureFile(keyPath, encodeApiKeyEnvelope('encrypted', sealed))
    cachedZcodePlanApiKey = trimmed
    return
  }
  if (existsSync(keyPath) && getZcodePlanApiKeyProtection() !== 'plaintext') {
    throw new Error(
      'GLM Coding Plan API key could not be stored securely; the previous key was kept'
    )
  }
  console.warn(
    '[zcode] safeStorage encryption unavailable — storing GLM Coding Plan API key in plaintext'
  )
  // Why: capture the previous envelope — writeSecureFile has already replaced
  // the file by the time it reports that restriction failed, and deleting the
  // result must not take the user's previous working key with it.
  let previousEnvelope: Buffer | null = null
  if (existsSync(keyPath)) {
    try {
      previousEnvelope = readFileSync(keyPath)
    } catch {
      previousEnvelope = null
    }
  }
  const attemptedEnvelope = encodeApiKeyEnvelope('plaintext', Buffer.from(trimmed, 'utf8'))
  const wroteRestricted = writeSecureFile(keyPath, attemptedEnvelope)
  // Why: an unrestricted plaintext credential must never be reported as saved.
  if (!wroteRestricted) {
    rollbackPlaintextEnvelope(keyPath, attemptedEnvelope, previousEnvelope)
    throw new Error('GLM Coding Plan API key could not be stored securely on this device')
  }
  cachedZcodePlanApiKey = trimmed
}

export function readZcodePlanApiKey(): SecretOperation<string | null> {
  const path = getZcodePlanApiKeyPath()
  return runCredentialFileOperation(path, () => completeSecretOperations(readKey(path)))
}

function* readKey(keyPath: string): Generator<Promise<void>, string | null> {
  if (cachedZcodePlanApiKey !== null) {
    return cachedZcodePlanApiKey
  }
  if (!existsSync(keyPath)) {
    return null
  }
  // Why: keep hardening out of the decode/decrypt try below so a chmod/ACL
  // failure isn't misreported as a decrypt failure (matches hasZcodePlanApiKey).
  try {
    hardenExistingSecureFile(keyPath)
  } catch (error) {
    console.warn('[zcode] Failed to harden GLM Coding Plan API key file while reading', error)
  }
  try {
    const raw = readFileSync(keyPath)
    const envelope = decodeApiKeyEnvelope(raw)
    cachedZcodePlanApiKey = yield* readEnvelope(envelope)
    return cachedZcodePlanApiKey
  } catch (error) {
    console.error('[zcode] failed to decode/decrypt GLM Coding Plan API key', error)
    throw new Error('GLM Coding Plan API key could not be decrypted')
  }
}

export function clearZcodePlanApiKey(): SecretOperation<void> {
  const path = getZcodePlanApiKeyPath()
  return runCredentialFileOperation(path, () => {
    rmSync(path, { force: true })
    cachedZcodePlanApiKey = null
  })
}
