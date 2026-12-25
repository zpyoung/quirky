import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { z } from 'zod'
import { filesystemErrorCode } from '../fork-heimdall/filesystem-error-code'

const KEY_BYTES = 32
const NONCE_BYTES = 12
const TAG_BYTES = 16

/** The only plugin and project a sealed reference works for. */
export type SealOwner = { pluginKey: string; projectKey: string }

export type SealedReferences<T> = {
  issue: (owner: SealOwner, value: T) => Promise<string>
  /** Null for a reference this host didn't seal for this owner. */
  resolve: (owner: SealOwner, reference: string) => Promise<T | null>
}

async function readOrCreateKey(keyFile: string): Promise<Buffer> {
  const existing = await readFile(keyFile).catch((error: unknown) => {
    if (filesystemErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  })
  if (existing) {
    if (existing.length !== KEY_BYTES) {
      throw new Error('file_reference_key_unreadable')
    }
    return existing
  }
  await mkdir(dirname(keyFile), { recursive: true })
  const draft = `${keyFile}.${randomBytes(8).toString('hex')}`
  try {
    await writeFile(draft, randomBytes(KEY_BYTES), { mode: 0o600, flag: 'wx' })
    // Linking never replaces a key that another process created first.
    await link(draft, keyFile).catch((error: unknown) => {
      if (filesystemErrorCode(error) !== 'EEXIST') {
        throw error
      }
    })
  } finally {
    await rm(draft, { force: true })
  }
  return readFile(keyFile)
}

/**
 * A reference holds its sealed value instead of naming a stored record, so there is nothing to clean
 * up when a plugin forgets one. The same value always gets the same reference. `purpose` keeps
 * references of one kind from passing for another.
 */
export function sealedReferences<T>(
  keyFile: string,
  purpose: string,
  schema: z.ZodType<T>
): SealedReferences<T> {
  let loading: Promise<{ seal: Buffer; nonce: Buffer }> | undefined
  const keys = () => {
    loading ??= readOrCreateKey(keyFile).then((key) => {
      const derive = (info: string) => Buffer.from(hkdfSync('sha256', key, '', info, KEY_BYTES))
      return { seal: derive(`${purpose}/seal`), nonce: derive(`${purpose}/nonce`) }
    })
    loading.catch(() => {
      loading = undefined
    })
    return loading
  }
  const bindingOf = ({ pluginKey, projectKey }: SealOwner) =>
    Buffer.from(JSON.stringify([pluginKey, projectKey]))

  return {
    async issue(owner, value) {
      const { seal, nonce: nonceKey } = await keys()
      const text = JSON.stringify(schema.parse(value))
      const binding = bindingOf(owner)
      // Derived from the content, so a nonce only repeats for the same message.
      const nonce = createHmac('sha256', nonceKey)
        .update(JSON.stringify([binding.toString(), text]))
        .digest()
        .subarray(0, NONCE_BYTES)
      const cipher = createCipheriv('aes-256-gcm', seal, nonce).setAAD(binding)
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64url')
    },
    async resolve(owner, reference) {
      const { seal } = await keys()
      const sealed = Buffer.from(reference, 'base64url')
      const body = NONCE_BYTES + TAG_BYTES
      if (sealed.length <= body) {
        return null
      }
      try {
        const decipher = createDecipheriv('aes-256-gcm', seal, sealed.subarray(0, NONCE_BYTES), {
          authTagLength: TAG_BYTES
        })
          .setAAD(bindingOf(owner))
          .setAuthTag(sealed.subarray(NONCE_BYTES, body))
        const text = Buffer.concat([decipher.update(sealed.subarray(body)), decipher.final()])
        return schema.parse(JSON.parse(text.toString('utf8')))
      } catch {
        return null
      }
    }
  }
}
