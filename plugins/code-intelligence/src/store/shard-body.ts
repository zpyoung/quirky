import { createHash } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

/** The parts of one stored shard. Bodies are compressed JSON of facts, never source text. */
export type ShardParts = {
  key: string
  recipe: string | null
  outline: string
  body: Uint8Array
  contract: Uint8Array | null
}

/** Covers every part and its length, so a swapped or cut part is noticed. */
export function shardDigest({ key, recipe, outline, body, contract }: ShardParts): string {
  const hash = createHash('sha256')
  for (const part of [key, recipe ?? '', outline, body, contract ?? '']) {
    hash.update(`${typeof part === 'string' ? Buffer.byteLength(part) : part.byteLength}:`)
    hash.update(part)
  }
  return hash.digest('hex')
}

export function pack(value: unknown): Uint8Array {
  return deflateRawSync(JSON.stringify(value))
}

export function unpack(body: Uint8Array): unknown {
  return JSON.parse(inflateRawSync(body).toString('utf8'))
}
