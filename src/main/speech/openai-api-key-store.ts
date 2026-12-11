import { getSecretStore } from '../../shared/secret-store'
import { readCredentialFileProtection } from '../credential-file-protection'
import {
  classifyUnenvelopedCredential,
  type SecretAtRestProtection
} from '../../shared/secret-at-rest-protection'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { resolveRuntimeHome } from '../../shared/runtime-home'
import { runKeyedSerializedOperation } from '../cli/keyed-promise-queue'
import { writeCredentialFileAtomic } from '../integration-credential-file'

type StoredOpenAiKey = {
  encryptedKeyBase64: string
}

const OPENAI_SPEECH_TOKEN_FILE = 'openai-speech-token.enc'
let cachedOpenAiSpeechApiKey: string | null = null
let credentialRevision = 0
const pendingWrites = new Map<string, Promise<void>>()

function getQuirkyDir(): string {
  return join(resolveRuntimeHome(), '.quirky')
}

function ensureQuirkyDir(): void {
  const dir = getQuirkyDir()
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
}

export function getOpenAiKeyPath(): string {
  return join(getQuirkyDir(), OPENAI_SPEECH_TOKEN_FILE)
}

function readLegacyJsonStoredOpenAiKey(): StoredOpenAiKey | null {
  const keyPath = getOpenAiKeyPath()
  if (!existsSync(keyPath)) {
    return null
  }
  try {
    const parsed = JSON.parse(readFileSync(keyPath, 'utf8')) as Partial<StoredOpenAiKey>
    if (typeof parsed.encryptedKeyBase64 !== 'string' || parsed.encryptedKeyBase64 === '') {
      return null
    }
    return { encryptedKeyBase64: parsed.encryptedKeyBase64 }
  } catch {
    return null
  }
}

export async function hasOpenAiSpeechApiKey(): Promise<boolean> {
  // Why: Settings and model-state refresh call this on startup; checking file
  // existence avoids a decrypt that triggers macOS keychain prompts.
  return existsSync(getOpenAiKeyPath())
}

/**
 * Whether the stored key decrypts on this host. Why quirkyd needs it: a key the desktop sealed with
 * Electron's safeStorage exists on disk but quirkyd's own secret store cannot open it.
 */
export async function canReadOpenAiSpeechApiKey(): Promise<boolean> {
  if (!(await hasOpenAiSpeechApiKey())) {
    return false
  }
  try {
    await readOpenAiSpeechApiKey()
    return true
  } catch {
    return false
  }
}

/** How the stored speech key sits on disk, or null when none is stored. */
export async function getOpenAiSpeechApiKeyProtection(): Promise<SecretAtRestProtection | null> {
  // The legacy JSON wrapper only ever held base64 ciphertext, so it is sealed by shape.
  if (readLegacyJsonStoredOpenAiKey()) {
    return 'sealed'
  }
  return readCredentialFileProtection(getOpenAiKeyPath())
}

export async function saveOpenAiSpeechApiKey(apiKey: string): Promise<void> {
  const trimmed = apiKey.trim()
  if (!trimmed) {
    throw new Error('OpenAI API key is required')
  }
  const path = getOpenAiKeyPath()
  await runKeyedSerializedOperation(pendingWrites, path, async () => {
    const store = getSecretStore()
    let contents: Buffer
    if (await store.isEncryptionAvailable()) {
      contents = await store.encryptString(trimmed)
    } else {
      if (existsSync(path) && (await getOpenAiSpeechApiKeyProtection()) !== 'plaintext') {
        throw new Error('OpenAI API key could not be stored securely; the previous key was kept')
      }
      console.warn(
        '[speech] secret encryption unavailable — storing OpenAI speech key in plaintext'
      )
      contents = Buffer.from(trimmed, 'utf8')
    }
    ensureQuirkyDir()
    writeCredentialFileAtomic(path, contents)
    credentialRevision++
    cachedOpenAiSpeechApiKey = trimmed
  })
}

export async function readOpenAiSpeechApiKey(): Promise<string> {
  if (cachedOpenAiSpeechApiKey !== null) {
    return cachedOpenAiSpeechApiKey
  }

  const keyPath = getOpenAiKeyPath()
  if (!existsSync(keyPath)) {
    throw new Error('OpenAI API key is not configured')
  }
  const revision = credentialRevision
  try {
    const raw = readFileSync(keyPath)
    const legacyJson = readLegacyJsonStoredOpenAiKey()
    const decoded = legacyJson
      ? await getSecretStore().decryptString(Buffer.from(legacyJson.encryptedKeyBase64, 'base64'))
      : (await getSecretStore().isEncryptionAvailable())
        ? await decryptOrLegacyPlaintext(raw)
        : plaintextOnly(raw)
    if (revision !== credentialRevision) {
      return readOpenAiSpeechApiKey()
    }
    cachedOpenAiSpeechApiKey = decoded
    return decoded
  } catch {
    throw new Error('OpenAI API key could not be decrypted')
  }
}

// Why: with no sealing here, sealed bytes are another store's ciphertext, never a usable key.
function plaintextOnly(raw: Buffer): string {
  if (classifyUnenvelopedCredential(raw) !== 'plaintext') {
    throw new Error('sealed by another secret store')
  }
  return raw.toString('utf8')
}

// Why: a key saved before sealing became available stays plaintext until it is migrated or re-saved.
async function decryptOrLegacyPlaintext(raw: Buffer): Promise<string> {
  try {
    return await getSecretStore().decryptString(raw)
  } catch (error) {
    if (classifyUnenvelopedCredential(raw) === 'plaintext') {
      return raw.toString('utf8')
    }
    throw error
  }
}

export async function clearOpenAiSpeechApiKey(): Promise<void> {
  const path = getOpenAiKeyPath()
  await runKeyedSerializedOperation(pendingWrites, path, async () => {
    rmSync(path, { force: true })
    credentialRevision++
    cachedOpenAiSpeechApiKey = null
  })
}
