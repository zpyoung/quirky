import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { ScopedSqliteDatabase } from '../fork-heimdall/scoped-sqlite-database'
import type { WorkflowIdentity } from './plugin-workflow-store'

type Database = ReturnType<ScopedSqliteDatabase['connection']>
export function checkRecordQuota(db: Database, plugin: string, quota: number) {
  const size = db
    .prepare(
      'SELECT sum(length(CAST(value AS BLOB))+length(collection)+length(id)) AS bytes FROM records JOIN owners USING(scope) WHERE plugin=?'
    )
    .get(plugin)
  if (Number(size?.bytes) > quota) {
    throw new Error('quota_exceeded')
  }
}
export function applyRecordSchema(db: Database, identity: WorkflowIdentity) {
  const { scope, pluginKey, schema } = identity
  const range = identity.range ?? { min: 1, max: 1, write: 1 }
  db.prepare('INSERT OR IGNORE INTO owners VALUES(?,?)').run(scope, pluginKey)
  if (!db.prepare('SELECT 1 FROM owners WHERE scope=? AND plugin=?').get(scope, pluginKey)) {
    throw new Error('scope_denied')
  }
  const high = db.prepare('SELECT MAX(version) AS version FROM migrations WHERE scope=?').get(scope)
  const current = Number(high?.version ?? schema)
  if (current < range.min || current > range.max || schema !== range.write) {
    throw new Error('unsupported_schema')
  }
  const versions = new Set([schema, ...(range.additions ?? []).map((a) => a.version)])
  let changed = false
  for (const version of [...versions].sort((a, b) => a - b)) {
    const additions = range.additions?.filter((a) => a.version === version) ?? []
    const checksum = createHash('sha256').update(JSON.stringify(additions)).digest('hex')
    const prior = db
      .prepare('SELECT checksum FROM migrations WHERE scope=? AND version=?')
      .get(scope, version)
    if (prior) {
      if (prior.checksum !== checksum) {
        throw new Error('migration_conflict')
      }
      continue
    }
    if (high?.version && version < current) {
      throw new Error('migration_conflict')
    }
    for (const a of additions) {
      const scan = db.prepare(
        'SELECT id,value FROM records WHERE scope=? AND collection=? AND id>? ORDER BY id LIMIT 16'
      )
      const save = db.prepare(
        'UPDATE records SET revision=revision+1,schema=?,value=? WHERE scope=? AND collection=? AND id=?'
      )
      let after = ''
      for (;;) {
        const rows = scan.all(scope, a.collection, after)
        if (!rows.length) {
          break
        }
        for (const row of rows) {
          const value = z
            .record(z.string(), z.json())
            .parse(JSON.parse(z.string().parse(row.value)))
          after = z.string().parse(row.id)
          if (!Object.hasOwn(value, a.field)) {
            const text = JSON.stringify({ ...value, [a.field]: a.value })
            if (Buffer.byteLength(text) > 1024 * 1024) {
              throw new Error('payload_too_large')
            }
            save.run(version, text, scope, a.collection, after)
            changed = true
          }
        }
      }
    }
    db.prepare('INSERT INTO migrations VALUES(?,?,?)').run(scope, version, checksum)
  }
  return changed
}
