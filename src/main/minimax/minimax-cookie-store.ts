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

const MINIMAX_COOKIE_FILE = 'minimax-session-cookie.enc'
export const COOKIE_ENVELOPE_PREFIX = 'quirky-minimax-cookie:v1:'
let cachedMiniMaxCookie: string | null = null
let warnedMiniMaxCookieStatusHardenFailure = false

type MiniMaxCookieEnvelope = {
  kind: 'encrypted' | 'plaintext'
  payload: Buffer
}

function getQuirkyDir(): string {
  return join(resolveRuntimeHome(), '.quirky')
}

export function getMiniMaxCookiePath(): string {
  return join(getQuirkyDir(), MINIMAX_COOKIE_FILE)
}

function encodeCookieEnvelope(kind: MiniMaxCookieEnvelope['kind'], payload: Buffer): string {
  return `${COOKIE_ENVELOPE_PREFIX}${kind}:${payload.toString('base64')}`
}

function decodeCookieEnvelope(raw: Buffer): MiniMaxCookieEnvelope | null {
  const text = raw.toString('utf8')
  if (!text.startsWith(COOKIE_ENVELOPE_PREFIX)) {
    return null
  }
  const rest = text.slice(COOKIE_ENVELOPE_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator === -1) {
    throw new Error('MiniMax session cookie could not be decrypted')
  }
  const kind = rest.slice(0, separator)
  if (kind !== 'encrypted' && kind !== 'plaintext') {
    throw new Error('MiniMax session cookie could not be decrypted')
  }
  return {
    kind,
    payload: Buffer.from(rest.slice(separator + 1), 'base64')
  }
}

// Why: migrates cookies saved before the envelope format existed. Older files
// hold raw bytes (safeStorage-encrypted or plaintext), so we sniff the content
// to tell the two apart rather than removing this as seemingly dead code.
function looksLikeCookieHeader(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) {
    return false
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index)
    if (code < 32 || code === 127) {
      return false
    }
  }
  return (
    /^Cookie:\s*\S+/i.test(trimmed) ||
    /(?:^|;\s*)[A-Za-z0-9_.-]+\s*=/.test(trimmed) ||
    /(?:^|[;\s])[A-Za-z0-9_.-]+\s*:\s*["'][^"']+["']/.test(trimmed)
  )
}

function* readEnvelope(envelope: MiniMaxCookieEnvelope): Generator<Promise<void>, string> {
  if (envelope.kind === 'plaintext') {
    return envelope.payload.toString('utf8')
  }
  const store = getSecretStore()
  if (!(yield* waitForSecret(store.isEncryptionAvailable()))) {
    throw new Error('MiniMax session cookie could not be decrypted')
  }
  return yield* waitForSecret(store.decryptString(envelope.payload))
}

function* readLegacyCookie(raw: Buffer): Generator<Promise<void>, string> {
  const store = getSecretStore()
  if (yield* waitForSecret(store.isEncryptionAvailable())) {
    try {
      return yield* waitForSecret(store.decryptString(raw))
    } catch {
      const plaintext = raw.toString('utf8')
      if (looksLikeCookieHeader(plaintext)) {
        return plaintext
      }
      throw new Error('MiniMax session cookie could not be decrypted')
    }
  }
  const plaintext = raw.toString('utf8')
  if (looksLikeCookieHeader(plaintext)) {
    return plaintext
  }
  throw new Error('MiniMax session cookie could not be decrypted')
}

/**
 * How the stored cookie is protected, or null when none is stored.
 *
 * Envelope kind where there is one; otherwise the same sniff the legacy reader uses, so
 * a pre-envelope file is reported as what it actually is. No decrypt, so this is safe to
 * call from a status handler without provoking a keychain prompt.
 */
export function getMiniMaxSessionCookieProtection(): SecretAtRestProtection | null {
  const cookiePath = getMiniMaxCookiePath()
  if (!existsSync(cookiePath)) {
    return null
  }
  try {
    const raw = readFileSync(cookiePath)
    const envelope = decodeCookieEnvelope(raw)
    if (envelope) {
      return envelope.kind === 'plaintext' ? 'plaintext' : 'sealed'
    }
    return looksLikeCookieHeader(raw.toString('utf8')) ? 'plaintext' : 'sealed'
  } catch {
    return null
  }
}

export function hasMiniMaxSessionCookie(): boolean {
  const keyPath = getMiniMaxCookiePath()
  if (!existsSync(keyPath)) {
    return false
  }
  try {
    hardenExistingSecureFile(keyPath)
  } catch (error) {
    if (!warnedMiniMaxCookieStatusHardenFailure) {
      warnedMiniMaxCookieStatusHardenFailure = true
      console.warn('[minimax] Failed to harden MiniMax cookie file while checking status', error)
    }
  }
  return true
}

export function saveMiniMaxSessionCookie(cookie: string): SecretOperation<void> {
  const path = getMiniMaxCookiePath()
  return runCredentialFileOperation(path, () => completeSecretOperations(saveCookie(path, cookie)))
}

function* saveCookie(path: string, cookie: string): Generator<Promise<void>, void> {
  const trimmed = cookie.trim()
  if (!trimmed) {
    throw new Error('MiniMax session cookie is required')
  }
  const store = getSecretStore()
  if (yield* waitForSecret(store.isEncryptionAvailable())) {
    const sealed = yield* waitForSecret(store.encryptString(trimmed))
    writeSecureFile(path, encodeCookieEnvelope('encrypted', sealed))
    cachedMiniMaxCookie = trimmed
    return
  }
  if (existsSync(path) && getMiniMaxSessionCookieProtection() !== 'plaintext') {
    throw new Error(
      'MiniMax session cookie could not be stored securely; the previous cookie was kept'
    )
  }
  console.warn('[minimax] safeStorage encryption unavailable — storing MiniMax cookie in plaintext')
  writeSecureFile(path, encodeCookieEnvelope('plaintext', Buffer.from(trimmed, 'utf8')))
  cachedMiniMaxCookie = trimmed
}

export function readMiniMaxSessionCookie(): SecretOperation<string | null> {
  const path = getMiniMaxCookiePath()
  return runCredentialFileOperation(path, () => completeSecretOperations(readCookie(path)))
}

function* readCookie(keyPath: string): Generator<Promise<void>, string | null> {
  if (cachedMiniMaxCookie !== null) {
    return cachedMiniMaxCookie
  }
  if (!existsSync(keyPath)) {
    return null
  }
  // Why: keep hardening out of the decode/decrypt try below so a chmod/ACL
  // failure isn't misreported as a decrypt failure (matches hasMiniMaxSessionCookie).
  try {
    hardenExistingSecureFile(keyPath)
  } catch (error) {
    console.warn('[minimax] Failed to harden MiniMax cookie file while reading', error)
  }
  try {
    const raw = readFileSync(keyPath)
    const envelope = decodeCookieEnvelope(raw)
    cachedMiniMaxCookie = envelope ? yield* readEnvelope(envelope) : yield* readLegacyCookie(raw)
    return cachedMiniMaxCookie
  } catch (error) {
    console.error('[minimax] failed to decode/decrypt session cookie', error)
    throw new Error('MiniMax session cookie could not be decrypted')
  }
}

export function clearMiniMaxSessionCookie(): SecretOperation<void> {
  const path = getMiniMaxCookiePath()
  return runCredentialFileOperation(path, () => {
    rmSync(path, { force: true })
    cachedMiniMaxCookie = null
  })
}
