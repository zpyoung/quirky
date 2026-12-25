import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { digestOf } from '../content-digest'
import { handoffTransport, type HandoffTransport } from '../extraction/module-facts'
import type { ContractRow } from '../resolution/contract-rows'

/** Rough cost of one row and its index, on top of its text. */
const ROW_BYTES = 96

const count = z.number()
const text = z.string().nullable()
const capabilityRow = z.object({
  module: z.string(),
  at: count,
  transport: handoffTransport,
  name: z.string(),
  literal: count,
  digest: text,
  provider: text,
  version: count.nullable(),
  path: text,
  symbol: text,
  line: count,
  answers: count
})
const senderRow = z.object({ path: z.string(), provider: text })
const manifestRow = z.object({ path: z.string(), key: z.string() })

/** A contract with the first place that answers it, and how many others do. */
export type StoredCapability = Omit<z.infer<typeof capabilityRow>, 'literal'> & { literal: boolean }

/** Where a page ends, so the next one goes on from there. */
export type CapabilityPosition = { module: string; at: number }

export type CapabilityQuery = {
  /** Every word has to be in the name, the file or the function. */
  words: readonly string[]
  /** Null for every transport except events, which code has too many of to list unasked. */
  transport: HandoffTransport | null
}

const COLUMNS = [
  'role',
  'transport',
  'name',
  'literal',
  'digest',
  'provider',
  'version',
  'path',
  'symbol',
  'line'
] as const

const escaped = (word: string) => `%${word.toLowerCase().replaceAll(/[\\%_]/g, '\\$&')}%`

/** Lists the contracts of an index by name. Rows belong to a shard and go away with it. */
export class ContractTable {
  constructor(private readonly db: DatabaseSync) {}

  static bytes(rows: readonly ContractRow[]): number {
    return rows.reduce((total, { name, path, symbol }) => {
      return total + ROW_BYTES + name.length + (path?.length ?? 0) + (symbol?.length ?? 0)
    }, 0)
  }

  replace(shard: number, rows: readonly ContractRow[]): void {
    this.db.prepare('DELETE FROM contracts WHERE shard = ?').run(shard)
    const insert = this.db.prepare(
      `INSERT INTO contracts (shard, at, ${COLUMNS.join(', ')})
       VALUES (?, ?, ${COLUMNS.map(() => '?').join(', ')})`
    )
    for (const [at, row] of rows.entries()) {
      insert.run(
        shard,
        at,
        ...COLUMNS.map((column) => (column === 'literal' ? Number(row.literal) : row[column]))
      )
    }
  }

  /** One row for each contract, at the first place that answers it, in the order of the files. */
  capabilities(
    partition: number,
    { words, transport }: CapabilityQuery,
    after: CapabilityPosition | null,
    limit: number
  ): StoredCapability[] {
    // Each word can be at any of the places that answer, not only at the first one.
    const matches = words.map(
      (_, at) =>
        `MAX(lower(c.name) LIKE ? ESCAPE '\\' OR coalesce(c.digest = ?, 0)
          OR lower(m.path) LIKE ? ESCAPE '\\'
          OR lower(coalesce(c.symbol, '')) LIKE ? ESCAPE '\\') OVER same AS word${at},`
    )
    return this.db
      .prepare(
        `WITH answered AS (
           SELECT m.path AS module, c.at, c.transport, c.name, c.literal, c.digest, c.provider,
             c.version, c.path, c.symbol, c.line, ${matches.join(' ')}
             COUNT(*) OVER same AS answers,
             ROW_NUMBER() OVER (same ORDER BY m.path, c.at) AS place
           FROM contracts c JOIN modules m ON m.links = c.shard
           WHERE m.partition_id = ? AND c.role = 'handle'
             AND ${transport === null ? "c.transport <> 'event'" : 'c.transport = ?'}
           WINDOW same AS (
             PARTITION BY c.transport, coalesce(c.digest, c.name), c.provider, c.version
           )
         )
         SELECT * FROM answered
         WHERE place = 1 AND (module, at) > (?, ?) ${words.map((_, at) => `AND word${at}`).join(' ')}
         ORDER BY module, at LIMIT ?`
      )
      .all(
        ...words.flatMap((word) => {
          const pattern = escaped(word)
          return [pattern, digestOf(word), pattern, pattern]
        }),
        partition,
        ...(transport === null ? [] : [transport]),
        after?.module ?? '',
        after?.at ?? -1,
        limit
      )
      .map((row) => {
        const { literal, ...rest } = capabilityRow.parse(row)
        return { ...rest, literal: literal === 1 }
      })
  }

  /**
   * The files that send to a contract, which is not every file that relies on it. One without a
   * provider doesn't say which plugin it means.
   */
  senders(
    partition: number,
    { transport, digest, provider }: StoredCapability,
    limit: number
  ): { path: string; provider: string | null }[] {
    return this.db
      .prepare(
        `SELECT DISTINCT m.path, c.provider FROM contracts c JOIN modules m ON m.links = c.shard
         WHERE c.digest = ? AND c.role = 'send' AND c.transport = ?
           AND (c.provider IS NULL OR c.provider = ?) AND m.partition_id = ?
         ORDER BY m.path LIMIT ?`
      )
      .all(digest, transport, provider === null ? null : digestOf(provider), partition, limit)
      .map((row) => senderRow.parse(row))
  }

  /** Every manifest that offers something, with the key of its plugin. */
  manifests(partition: number): { path: string; key: string }[] {
    return this.db
      .prepare(
        `SELECT DISTINCT m.path, c.provider AS key
         FROM contracts c JOIN modules m ON m.links = c.shard
         WHERE m.partition_id = ? AND c.role = 'handle' AND c.provider IS NOT NULL`
      )
      .all(partition)
      .map((row) => manifestRow.parse(row))
  }
}
