import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

/** Rough cost of one key in the table and its index. */
export const LINK_KEY_BYTES = 32

const pathRow = z.object({ path: z.string() })

/** 48 bits, which a JavaScript number holds exactly. A reader checks what it finds, so a clash costs one read. */
function keyNumber(key: string): number {
  return createHash('sha256').update(key).digest().readUIntBE(0, 6)
}

/** Finds modules by what their links mention. A key belongs to a shard and goes away with it. */
export class LinkKeyIndex {
  constructor(private readonly db: DatabaseSync) {}

  replace(shard: number, keys: readonly string[]): void {
    this.db.prepare('DELETE FROM link_keys WHERE shard = ?').run(shard)
    const insert = this.db.prepare('INSERT OR IGNORE INTO link_keys (shard, key) VALUES (?, ?)')
    for (const key of keys) {
      insert.run(shard, keyNumber(key))
    }
  }

  modules(partition: number, key: string, limit: number): string[] {
    return this.db
      .prepare(
        `SELECT m.path FROM link_keys k JOIN modules m ON m.links = k.shard
         WHERE k.key = ? AND m.partition_id = ? ORDER BY m.path LIMIT ?`
      )
      .all(keyNumber(key), partition, limit)
      .map((row) => pathRow.parse(row).path)
  }
}
