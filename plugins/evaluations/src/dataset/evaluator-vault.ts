import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'

const KEY_NAME = 'evaluator-material-v1'

const storedText = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('public'), text: z.string() }),
  z.strictObject({
    kind: z.literal('sealed'),
    iv: z.base64(),
    tag: z.base64(),
    data: z.base64()
  })
])

export class VaultUnavailable extends Error {
  constructor(readonly reason: 'vault_unavailable' | 'vault_key_lost' = 'vault_unavailable') {
    super(reason)
    this.name = 'VaultUnavailable'
  }
}

let creating: Promise<Buffer> | undefined

/**
 * Seals what only evaluators may read. Agents run as the same user as Quirky and can open its
 * database, but not the host's secret store, which holds the key.
 */
export class EvaluatorVault {
  private constructor(
    private readonly key: Buffer | null,
    /** The secret store answered that it has no key, and something is sealed with one. */
    readonly keyIsLost = false
  ) {}

  static async open(
    secrets: Context['secrets'] | undefined,
    holdsSealedText: boolean
  ): Promise<EvaluatorVault> {
    const { key, isAbsent } = await readKey(secrets)
    return new EvaluatorVault(key, isAbsent && holdsSealedText)
  }

  /** Makes the key when there is none. Where the host can't keep a secret, nothing is stored. */
  static async create(
    secrets: Context['secrets'] | undefined,
    holdsSealedText: boolean
  ): Promise<EvaluatorVault> {
    const opened = await EvaluatorVault.open(secrets, holdsSealedText)
    // A new key could never open what a lost one sealed.
    if (opened.key || !secrets || holdsSealedText) {
      return opened
    }
    creating ??= makeKey(secrets).finally(() => {
      creating = undefined
    })
    return new EvaluatorVault(await creating.catch(() => null))
  }

  get canSeal(): boolean {
    return this.key !== null
  }

  /** `place` ties the text to one row, so sealed text can't be moved to another case. */
  seal(text: string, place: string, isPublic: boolean): string {
    if (isPublic) {
      return JSON.stringify({ kind: 'public', text })
    }
    if (!this.key) {
      throw new VaultUnavailable(this.keyIsLost ? 'vault_key_lost' : 'vault_unavailable')
    }
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv).setAAD(Buffer.from(place))
    const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
    return JSON.stringify({
      kind: 'sealed',
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64')
    })
  }

  unseal(stored: string, place: string): string {
    const value = storedText.parse(JSON.parse(stored))
    if (value.kind === 'public') {
      return value.text
    }
    if (!this.key) {
      throw new VaultUnavailable(this.keyIsLost ? 'vault_key_lost' : 'vault_unavailable')
    }
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(value.iv, 'base64'), {
      authTagLength: 16
    })
      .setAAD(Buffer.from(place))
      .setAuthTag(Buffer.from(value.tag, 'base64'))
    try {
      return Buffer.concat([
        decipher.update(Buffer.from(value.data, 'base64')),
        decipher.final()
      ]).toString('utf8')
    } catch {
      throw new VaultUnavailable()
    }
  }
}

async function readKey(
  secrets: Context['secrets'] | undefined
): Promise<{ key: Buffer | null; isAbsent: boolean }> {
  try {
    const value = (await secrets?.get(KEY_NAME))?.value
    return { key: value ? Buffer.from(value, 'base64') : null, isAbsent: value === null }
  } catch {
    // A locked key store says nothing about whether the key is still there.
    return { key: null, isAbsent: false }
  }
}

async function makeKey(secrets: Context['secrets']): Promise<Buffer> {
  // A key that can't be read must not be replaced, or everything it sealed would be lost.
  const { value } = await secrets.get(KEY_NAME)
  if (!value) {
    await secrets.set(KEY_NAME, randomBytes(32).toString('base64'))
  }
  const saved = await secrets.get(KEY_NAME)
  if (!saved.value) {
    throw new VaultUnavailable()
  }
  return Buffer.from(saved.value, 'base64')
}
