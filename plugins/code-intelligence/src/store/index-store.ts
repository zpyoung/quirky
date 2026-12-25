import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { inTransaction } from './index-db'
import {
  generationRecordSchema,
  type GenerationRecord,
  type PartitionKey
} from './index-generation'
import type { ContractRow } from '../resolution/contract-rows'
import { ContractTable } from './contract-table'
import { ReviewContextTable } from './review-context-table'
import { LINK_KEY_BYTES, LinkKeyIndex } from './link-key-index'
import { pack, shardDigest, unpack, type ShardParts } from './shard-body'

type ShardKind = 'facts' | 'links'

/** One refresh in progress. Shards it uses stay until it ends, even when nothing refers to them. */
export type Build = { partition: number; key: PartitionKey; ticket: number; pins: Set<number> }

/** What a partition holds now, with the key it is stored under. */
export type PublishedIndex = { partition: number; key: PartitionKey; record: GenerationRecord }

export type StoredModule = { path: string; contentDigest: string; facts: number; links: number }

/** The workspaces of each granted project. A workspace can move from one project to another. */
export type Approval = ReadonlyMap<string, ReadonlySet<string>>

const INDEX_QUOTA_BYTES = 100 * 1024 * 1024

/** Rough cost of a row in `modules` with its indexes. */
const MODULE_ROW_BYTES = 256
const ORPHAN_AGE_MS = 60 * 60 * 1000

export class QuotaExceeded extends Error {
  constructor() {
    super('quota_exceeded')
    this.name = 'QuotaExceeded'
  }
}

/** A shard this build relied on is gone, so publishing would leave a hole. */
export class MissingShard extends Error {
  constructor() {
    super('missing_shard')
    this.name = 'MissingShard'
  }
}

const number = z.number()
const text = z.string()
const bytes = z.instanceof(Uint8Array)
const shardRow = z.object({
  id: number,
  key: text,
  recipe: text.nullable(),
  outline: text,
  body: bytes,
  contract: bytes.nullable(),
  digest: text
})
const partitionRow = z.object({
  id: number,
  host_id: text,
  project_key: text,
  workspace_id: text,
  view: text,
  record: text.nullable()
})
const ticketRow = z.object({ id: number, next_ticket: number })
const idRow = z.object({ id: number })
const scopeRow = z.object({ id: number, project_key: text, workspace_id: text })
const totalRow = z.object({ total: number })
const bytesRow = z.object({ bytes: number })
const moduleRow = z.object({
  path: text,
  content_digest: text,
  facts: number,
  links: number
})

const UNREFERENCED = `NOT EXISTS (SELECT 1 FROM modules WHERE facts = shards.id)
  AND NOT EXISTS (SELECT 1 FROM modules WHERE links = shards.id)`

function storedRecord(value: string): GenerationRecord | null {
  try {
    return generationRecordSchema.parse(JSON.parse(value))
  } catch {
    return null
  }
}

/** Keeps generations and the shards they share. Nothing here is the only copy of anything. */
export class IndexStore {
  private readonly builds = new Set<Build>()
  /** Null after a delete, when the next question has to count again. */
  private used: number | null = null
  private readonly linkKeys: LinkKeyIndex
  /** What can be asked about in each index. */
  readonly contracts: ContractTable
  readonly contexts: ReviewContextTable

  constructor(
    private readonly db: DatabaseSync,
    private readonly quotaBytes = INDEX_QUOTA_BYTES,
    private readonly now: () => number = Date.now
  ) {
    this.linkKeys = new LinkKeyIndex(db)
    this.contracts = new ContractTable(db)
    this.contexts = new ReviewContextTable(db)
  }

  begin(key: PartitionKey): Build {
    const row = ticketRow.parse(
      this.db
        .prepare(
          `INSERT INTO partitions (host_id, project_key, workspace_id, view, next_ticket, used_at)
           VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT DO UPDATE SET next_ticket = next_ticket + 1, used_at = excluded.used_at
           RETURNING id, next_ticket`
        )
        .get(key.hostId, key.projectKey, key.workspaceId, key.view, this.now())
    )
    const build = { partition: row.id, key, ticket: row.next_ticket, pins: new Set<number>() }
    this.builds.add(build)
    return build
  }

  end(build: Build): void {
    this.builds.delete(build)
  }

  /** The shard for a key, or null when there is none or it was damaged. */
  claim(build: Build, kind: ShardKind, key: string): { id: number; outline: unknown } | null {
    const { hostId, projectKey } = build.key
    const row = this.db
      .prepare(
        'SELECT * FROM shards WHERE host_id = ? AND project_key = ? AND kind = ? AND key = ?'
      )
      .get(hostId, projectKey, kind, key)
    return row ? this.verified(build, shardRow.parse(row)) : null
  }

  /** Shards made from the same input, which can still differ in what they depended on. */
  claimByRecipe(
    build: Build,
    recipe: string,
    accept: (outline: unknown) => boolean
  ): { id: number; outline: unknown } | null {
    const { hostId, projectKey } = build.key
    const rows = this.db
      .prepare(
        `SELECT * FROM shards WHERE host_id = ? AND project_key = ? AND recipe = ?
         ORDER BY created_at DESC, id DESC LIMIT 8`
      )
      .all(hostId, projectKey, recipe)
    for (const row of rows) {
      const shard = this.verified(build, shardRow.parse(row))
      if (shard && accept(shard.outline)) {
        return shard
      }
    }
    return null
  }

  save(
    build: Build,
    kind: ShardKind,
    shard: {
      key: string
      recipe?: string
      outline: unknown
      body: unknown
      contract?: unknown
      keys?: readonly string[]
      contracts?: readonly ContractRow[]
    }
  ): number {
    const { hostId, projectKey } = build.key
    const parts: ShardParts = {
      key: shard.key,
      recipe: shard.recipe ?? null,
      outline: JSON.stringify(shard.outline),
      body: pack(shard.body),
      contract: shard.contract === undefined ? null : pack(shard.contract)
    }
    const { keys = [], contracts = [] } = shard
    const size =
      parts.body.byteLength +
      (parts.contract?.byteLength ?? 0) +
      Buffer.byteLength(parts.outline) +
      keys.length * LINK_KEY_BYTES +
      ContractTable.bytes(contracts)
    this.makeRoom(build, size)
    const id = inTransaction(this.db, () => {
      const row = this.db
        .prepare(
          `INSERT INTO shards
             (host_id, project_key, kind, key, recipe, outline, body, contract, digest, bytes, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO UPDATE SET recipe = excluded.recipe, outline = excluded.outline,
             body = excluded.body, contract = excluded.contract, digest = excluded.digest,
             bytes = excluded.bytes
           RETURNING id`
        )
        .get(
          hostId,
          projectKey,
          kind,
          parts.key,
          parts.recipe,
          parts.outline,
          parts.body,
          parts.contract,
          shardDigest(parts),
          size,
          this.now()
        )
      const saved = idRow.parse(row).id
      this.linkKeys.replace(saved, keys)
      this.contracts.replace(saved, contracts)
      return saved
    })
    this.used = this.used === null ? null : this.used + size
    build.pins.add(id)
    return id
  }

  /** The contract in a facts shard that a build has claimed. */
  contract(id: number): unknown {
    const shard = this.shard(id)
    if (!shard?.contract) {
      throw new MissingShard()
    }
    return unpack(shard.contract)
  }

  /** Swaps in a finished generation, or changes nothing when a newer one got there first. */
  publish(
    build: Build,
    modules: readonly StoredModule[],
    record: GenerationRecord
  ): 'published' | 'superseded' {
    this.makeRoom(build, modules.length * MODULE_ROW_BYTES)
    const outcome = inTransaction(this.db, () => {
      const current = this.db
        .prepare(
          `UPDATE partitions SET generation_id = ?, record = ?, published_ticket = ?, used_at = ?
           WHERE id = ? AND published_ticket < ?`
        )
        .run(
          record.id,
          JSON.stringify(record),
          build.ticket,
          this.now(),
          build.partition,
          build.ticket
        )
      if (current.changes !== 1) {
        return 'superseded' as const
      }
      const replaced = this.shardsOf(build.partition)
      this.db.prepare('DELETE FROM modules WHERE partition_id = ?').run(build.partition)
      const insert = this.db.prepare(
        `INSERT INTO modules (partition_id, path, content_digest, facts, links)
         SELECT ?, ?, ?, f.id, l.id FROM shards f JOIN shards l ON l.id = ? WHERE f.id = ?`
      )
      for (const { path, contentDigest, facts, links } of modules) {
        const { changes } = insert.run(build.partition, path, contentDigest, links, facts)
        if (changes !== 1) {
          throw new MissingShard()
        }
      }
      this.deleteUnused(replaced)
      return 'published' as const
    })
    this.used = null
    this.reclaim()
    return outcome
  }

  /** The current generation of a partition. Reading it marks it as in use. */
  published(key: PartitionKey): PublishedIndex | null {
    return this.partition(
      'host_id = ? AND project_key = ? AND workspace_id = ? AND view = ?',
      key.hostId,
      key.projectKey,
      key.workspaceId,
      key.view
    )
  }

  /**
   * Every current index of a project's saved files, newest first. One with unsaved buffers can't be
   * shown again, and one of a pinned tree only means something next to the other side of its
   * comparison. It marks none of them as used.
   */
  generationsOf(hostId: string, projectKey: string): GenerationRecord[] {
    return this.db
      .prepare(
        `SELECT * FROM partitions
         WHERE host_id = ? AND project_key = ? AND generation_id IS NOT NULL
           AND view NOT LIKE '%,true]' AND view NOT LIKE '["pinned"%'`
      )
      .all(hostId, projectKey)
      .flatMap((row) => storedRecord(partitionRow.parse(row).record ?? '') ?? [])
      .sort((a, b) => b.publishedAt - a.publishedAt)
  }

  /** Leaves a workspace its latest indexes of pinned trees, since nobody asks for the older ones. */
  keepPinned({ hostId, projectKey, workspaceId }: PartitionKey, limit: number): void {
    const active = new Set([...this.builds].map(({ partition }) => partition))
    const old = this.db
      .prepare(
        `SELECT id FROM partitions
         WHERE host_id = ? AND project_key = ? AND workspace_id = ? AND view LIKE '["pinned"%'
         ORDER BY used_at DESC, id DESC LIMIT -1 OFFSET ?`
      )
      .all(hostId, projectKey, workspaceId, limit)
      .map((row) => idRow.parse(row).id)
      .filter((id) => !active.has(id))
    if (old.length > 0) {
      inTransaction(this.db, () => old.forEach((id) => this.dropPartition(id)))
      this.used = null
      this.reclaim()
    }
  }

  /** Finds a generation by ID inside one project. An ID from another project finds nothing. */
  generation(hostId: string, projectKey: string, generationId: string): PublishedIndex | null {
    return this.partition(
      'host_id = ? AND project_key = ? AND generation_id = ?',
      hostId,
      projectKey,
      generationId
    )
  }

  modules(partition: number, after: string, limit: number): StoredModule[] {
    return this.db
      .prepare(
        `SELECT path, content_digest, facts, links FROM modules
         WHERE partition_id = ? AND path > ? ORDER BY path LIMIT ?`
      )
      .all(partition, after, limit)
      .map((row) => {
        const { content_digest: contentDigest, ...rest } = moduleRow.parse(row)
        return { ...rest, contentDigest }
      })
  }

  module(partition: number, path: string): StoredModule | null {
    const [next] = this.db
      .prepare(
        `SELECT path, content_digest, facts, links FROM modules
         WHERE partition_id = ? AND path = ?`
      )
      .all(partition, path)
    if (!next) {
      return null
    }
    const { content_digest: contentDigest, ...rest } = moduleRow.parse(next)
    return { ...rest, contentDigest }
  }

  /** The modules of a partition whose links carry a key, in the order of their paths. */
  modulesWith(partition: number, key: string, limit: number): string[] {
    return this.linkKeys.modules(partition, key, limit)
  }

  /** What reading a shard costs, or null when it is gone. */
  bytes(id: number): number | null {
    const row = this.db.prepare('SELECT bytes FROM shards WHERE id = ?').get(id)
    return row ? bytesRow.parse(row).bytes : null
  }

  body(id: number): unknown {
    const shard = this.shard(id)
    return shard ? unpack(shard.body) : null
  }

  outline(id: number): unknown {
    const shard = this.shard(id)
    return shard ? JSON.parse(shard.outline) : null
  }

  /** Drops everything outside today's grants, and what interrupted refreshes left behind. */
  purge(approval: Approval): void {
    const rows = this.db.prepare('SELECT id, project_key, workspace_id FROM partitions').all()
    const stale = rows
      .map((row) => scopeRow.parse(row))
      .filter((row) => !approval.get(row.project_key)?.has(row.workspace_id))
    const abandoned = this.db
      .prepare(`SELECT id FROM shards WHERE created_at < ? AND ${UNREFERENCED}`)
      .all(this.now() - ORPHAN_AGE_MS)
    const revoked = this.db
      .prepare('SELECT DISTINCT project_key FROM shards')
      .all()
      .map((row) => text.parse(row.project_key))
      .filter((key) => !approval.has(key))
    inTransaction(this.db, () => {
      for (const { id } of stale) {
        this.dropPartition(id)
      }
      for (const key of revoked) {
        this.db.prepare('DELETE FROM shards WHERE project_key = ?').run(key)
      }
      this.deleteUnused(abandoned.map((row) => idRow.parse(row).id))
    })
    const contexts = this.contexts.purge((key) => approval.has(key))
    if (stale.length + revoked.length + abandoned.length + contexts > 0) {
      this.used = null
      this.reclaim()
      // The log can still hold what was just removed.
      this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all()
    }
  }

  usedBytes(): number {
    this.used ??= this.countBytes()
    return this.used
  }

  private countBytes(): number {
    const shards = totalRow.parse(
      this.db.prepare('SELECT COALESCE(SUM(bytes), 0) AS total FROM shards').get()
    )
    const modules = totalRow.parse(this.db.prepare('SELECT COUNT(*) AS total FROM modules').get())
    return shards.total + modules.total * MODULE_ROW_BYTES
  }

  close(): void {
    this.db.close()
  }

  /** Every other index can be built again, so the least recently used one makes way first. */
  private makeRoom(build: Build, needed: number): void {
    let free = this.quotaBytes - this.usedBytes()
    if (free >= needed) {
      return
    }
    const orphans = this.db.prepare(`SELECT id FROM shards WHERE ${UNREFERENCED}`).all()
    inTransaction(this.db, () => this.deleteUnused(orphans.map((row) => idRow.parse(row).id)))
    this.used = null
    const active = new Set([...this.builds].map(({ partition }) => partition))
    const others = this.db
      .prepare('SELECT id FROM partitions WHERE id <> ? ORDER BY used_at, id')
      .all(build.partition)
      .map((row) => idRow.parse(row).id)
      .filter((id) => !active.has(id))
    for (;;) {
      free = this.quotaBytes - this.usedBytes()
      if (free >= needed) {
        break
      }
      const oldest = others.shift()
      if (oldest === undefined) {
        throw new QuotaExceeded()
      }
      inTransaction(this.db, () => this.dropPartition(oldest))
      this.used = null
    }
    this.reclaim()
  }

  private dropPartition(id: number): void {
    const shards = this.shardsOf(id)
    this.db.prepare('DELETE FROM partitions WHERE id = ?').run(id)
    this.deleteUnused(shards)
  }

  private shardsOf(partition: number): number[] {
    return this.db
      .prepare(
        `SELECT facts AS id FROM modules WHERE partition_id = ?
         UNION SELECT links FROM modules WHERE partition_id = ?`
      )
      .all(partition, partition)
      .map((row) => idRow.parse(row).id)
  }

  private deleteUnused(ids: readonly number[]): void {
    const remove = this.db.prepare(`DELETE FROM shards WHERE id = ? AND ${UNREFERENCED}`)
    for (const id of ids) {
      if (![...this.builds].some(({ pins }) => pins.has(id))) {
        remove.run(id)
      }
    }
  }

  private reclaim(): void {
    // Stepping the pragma to its end is what frees the pages.
    this.db.prepare('PRAGMA incremental_vacuum').all()
  }

  private partition(where: string, ...values: string[]): PublishedIndex | null {
    const found = this.db
      .prepare(`SELECT * FROM partitions WHERE ${where} AND generation_id IS NOT NULL`)
      .get(...values)
    const row = found && partitionRow.parse(found)
    if (!row?.record) {
      return null
    }
    const record = storedRecord(row.record)
    if (!record) {
      this.retract(row.id)
      return null
    }
    this.db.prepare('UPDATE partitions SET used_at = ? WHERE id = ?').run(this.now(), row.id)
    const { host_id: hostId, project_key: projectKey, workspace_id: workspaceId, view } = row
    return { partition: row.id, key: { hostId, projectKey, workspaceId, view }, record }
  }

  private retract(partition: number): void {
    this.db
      .prepare('UPDATE partitions SET generation_id = NULL, record = NULL WHERE id = ?')
      .run(partition)
  }

  private shard(id: number): z.infer<typeof shardRow> | null {
    const found = this.db.prepare('SELECT * FROM shards WHERE id = ?').get(id)
    return found ? this.intact(shardRow.parse(found)) : null
  }

  private verified(
    build: Build,
    row: z.infer<typeof shardRow>
  ): { id: number; outline: unknown } | null {
    const shard = this.intact(row)
    if (!shard) {
      return null
    }
    build.pins.add(shard.id)
    return { id: shard.id, outline: JSON.parse(shard.outline) }
  }

  /** Drops a damaged shard and retracts the generations that used it, since they now have a hole. */
  private intact(row: z.infer<typeof shardRow>): z.infer<typeof shardRow> | null {
    if (shardDigest(row) === row.digest) {
      return row
    }
    inTransaction(this.db, () => {
      const users = this.db
        .prepare('SELECT DISTINCT partition_id AS id FROM modules WHERE facts = ? OR links = ?')
        .all(row.id, row.id)
      for (const user of users) {
        this.retract(idRow.parse(user).id)
      }
      this.db.prepare('DELETE FROM shards WHERE id = ?').run(row.id)
    })
    this.used = null
    return null
  }
}
