import { createHash } from 'node:crypto'
import { z } from 'zod'

export const digestSchema = z.string().regex(/^[a-f0-9]{32}$/)

export function sha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex')
}

/** Half a SHA-256: enough to tell passages apart without doubling the size of every record. */
export function shortDigest(content: string): string {
  return sha256(content).slice(0, 32)
}

export function digestOf(value: unknown): string {
  return shortDigest(JSON.stringify(value))
}
