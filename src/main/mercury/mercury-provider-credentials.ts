// Each Mercury profile's Anthropic key, sealed by the host's secret store under the profile's own
// credential reference. The key is opened only in main, only to authenticate a relayed request, and
// never written anywhere a Mercury owner, the model or a client can read.

import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { getSecretStore, type SecretStore } from '../../shared/secret-store'

const CREDENTIALS_FILE = 'quirky-credentials.json'

const fileSchema = z.strictObject({
  version: z.literal(1),
  sealed: z.record(
    z.string().regex(/^[0-9a-f]{32}$/),
    z.strictObject({
      ciphertext: z.string().min(1),
      fingerprint: z.string(),
      updatedAt: z.number()
    })
  )
})
type CredentialsFile = z.infer<typeof fileSchema>

export class MercuryCredentialProtectionError extends Error {
  constructor() {
    super('Quirky needs Keychain protection before it can hold an API key for Mercury.')
  }
}

export class MercuryCredentialUnreadableError extends Error {
  constructor() {
    super("Quirky couldn't open this profile's protected API key.")
  }
}

/** A short digest that tells two keys apart without revealing either. */
export function mercuryCredentialFingerprint(apiKey: string): string {
  return createHash('sha256').update(`mercury-credential-v1\0${apiKey}`).digest('hex').slice(0, 12)
}

export type MercuryCredentialSummary = { fingerprint: string; updatedAt: number }

export class MercuryProviderCredentials {
  private cache: CredentialsFile | null = null
  private readonly listeners = new Set<(credentialRef: string) => void>()

  constructor(
    private readonly root: string,
    private readonly secrets: () => SecretStore = getSecretStore,
    private readonly now: () => number = Date.now
  ) {}

  /** Whether this host can seal a key at all; without it nothing is stored, never plaintext. */
  protectionAvailable(): boolean {
    const store = this.secrets()
    return store.isEncryptionAvailable() && store.describeProtectionGap() === null
  }

  summary(credentialRef: string): MercuryCredentialSummary | null {
    const entry = this.read().sealed[credentialRef]
    return entry ? { fingerprint: entry.fingerprint, updatedAt: entry.updatedAt } : null
  }

  save(credentialRef: string, apiKey: string): MercuryCredentialSummary {
    if (!this.protectionAvailable()) {
      throw new MercuryCredentialProtectionError()
    }
    const file = this.read()
    const entry = {
      ciphertext: this.secrets().encryptString(apiKey).toString('base64'),
      fingerprint: mercuryCredentialFingerprint(apiKey),
      updatedAt: this.now()
    }
    this.write({ ...file, sealed: { ...file.sealed, [credentialRef]: entry } })
    this.notify(credentialRef)
    return { fingerprint: entry.fingerprint, updatedAt: entry.updatedAt }
  }

  /** Opens the key for one relayed request; the caller holds it only as long as that request. */
  open(credentialRef: string): string | null {
    const entry = this.read().sealed[credentialRef]
    if (!entry) {
      return null
    }
    if (!this.protectionAvailable()) {
      throw new MercuryCredentialProtectionError()
    }
    try {
      return this.secrets().decryptString(Buffer.from(entry.ciphertext, 'base64'))
    } catch {
      throw new MercuryCredentialUnreadableError()
    }
  }

  remove(credentialRef: string): void {
    const file = this.read()
    if (!Object.hasOwn(file.sealed, credentialRef)) {
      return
    }
    const { [credentialRef]: _removed, ...rest } = file.sealed
    this.write({ ...file, sealed: rest })
    this.notify(credentialRef)
  }

  /** Called whenever a reference's key is replaced or removed, so its routes are revoked. */
  onChange(listener: (credentialRef: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify(credentialRef: string): void {
    for (const listener of this.listeners) {
      listener(credentialRef)
    }
  }

  private read(): CredentialsFile {
    if (this.cache) {
      return this.cache
    }
    let text: string | null = null
    try {
      text = readFileSync(join(this.root, CREDENTIALS_FILE), 'utf8')
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw new MercuryCredentialUnreadableError()
      }
    }
    if (text === null) {
      this.cache = { version: 1, sealed: {} }
      return this.cache
    }
    const parsed = fileSchema.safeParse(parseJson(text))
    if (!parsed.success) {
      throw new MercuryCredentialUnreadableError()
    }
    this.cache = parsed.data
    return parsed.data
  }

  private write(file: CredentialsFile): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const temporary = join(this.root, `.${CREDENTIALS_FILE}.${randomUUID()}`)
    writeFileSync(temporary, JSON.stringify(file), { mode: 0o600 })
    renameSync(temporary, join(this.root, CREDENTIALS_FILE))
    this.cache = file
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
