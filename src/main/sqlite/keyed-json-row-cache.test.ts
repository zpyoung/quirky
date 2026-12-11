import { runProcess } from '@quirky/process-host'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { hydrateKeyedJsonCache } from './keyed-json-cache-migration'
import {
  readKeyedJsonRows,
  writeKeyedJsonRows,
  type JsonCacheLocation
} from './keyed-json-row-cache'
import SyncDatabase from './sync-database'

let directory: string
let location: JsonCacheLocation
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'quirky-row-cache-test-'))
  location = { path: join(directory, 'cache.db'), version: 1, ordered: true }
})
afterEach(() => rmSync(directory, { recursive: true, force: true }))

describe('keyed cache snapshots', () => {
  it('updates only changed rows, removes evictions and preserves caller order', () => {
    const keep = { key: 'z', value: { value: 'keep' } }
    const first = writeKeyedJsonRows({
      location,
      revision: null,
      receipt: null,
      rows: [keep, { key: 'changed', value: 1 }, { key: 'evicted', value: 2 }]
    })
    if (!('revision' in first)) {
      throw new Error('Could not create test cache')
    }
    const db = new SyncDatabase(location.path)
    try {
      db.exec(`CREATE TRIGGER unchanged_row BEFORE UPDATE ON cache_rows WHEN OLD.key = 'z'
        BEGIN SELECT RAISE(ABORT, 'unchanged row was rewritten'); END;`)
    } finally {
      db.close()
    }
    const next = [keep, { key: 'changed', value: 4 }, { key: 'a', value: 5 }]
    writeKeyedJsonRows({ location, revision: first.revision, receipt: null, rows: next })
    expect(readKeyedJsonRows(location)?.rows).toEqual(next)
  })

  it('does not replace another instance’s committed snapshot or a newer schema', () => {
    const older = { location, receipt: null, revision: null, rows: [{ key: 'old', value: 1 }] }
    writeKeyedJsonRows({ ...older, rows: [{ key: 'new', value: 2 }] })
    expect(writeKeyedJsonRows(older)).toEqual({ conflict: true })
    const current = readKeyedJsonRows(location)
    expect(() => writeKeyedJsonRows({ ...older, location: { ...location, version: 2 } })).toThrow(
      'Unsupported row cache version'
    )
    expect(readKeyedJsonRows(location)).toEqual(current)
    expect(current?.rows).toEqual([{ key: 'new', value: 2 }])
  })

  it('does not treat a locked database as empty or replace the legacy source', () => {
    const legacyPath = join(directory, 'cache.json')
    writeFileSync(legacyPath, '"legacy"')
    writeKeyedJsonRows({
      location,
      receipt: null,
      revision: null,
      rows: [{ key: 'row', value: 'saved' }]
    })
    const lock = new SyncDatabase(location.path)
    try {
      lock.exec('BEGIN EXCLUSIVE')
      expect(() => load(legacyPath)).toThrow(/locked/i)
    } finally {
      lock.close()
    }
    expect(readFileSync(legacyPath, 'utf8')).toBe('"legacy"')
    expect(readKeyedJsonRows(location)?.rows).toEqual([{ key: 'row', value: 'saved' }])
  })

  it('rolls back an interrupted cache write and reads the previous committed rows', async () => {
    const rows = Array.from({ length: 8 }, (_, key) => ({
      key: String(key),
      value: 'saved'.repeat(2_048)
    }))
    writeKeyedJsonRows({ location, receipt: null, revision: null, rows })
    const committed = readKeyedJsonRows(location)
    const crash = await runProcess({
      program: process.execPath,
      args: [
        '-e',
        `const { DatabaseSync } = require('node:sqlite')
        const db = new DatabaseSync(process.argv[1])
        db.exec('PRAGMA cache_size = 1; PRAGMA synchronous = FULL; BEGIN IMMEDIATE')
        db.prepare("UPDATE cache_rows SET payload = replace(payload, 'saved', 'wreck')").run()
        process.kill(process.pid, 'SIGKILL')`,
        location.path
      ]
    })
    expect(crash.signal).toBe('SIGKILL')
    const readOnly = new SyncDatabase(location.path, { readonly: true })
    try {
      expect(() => readOnly.prepare('SELECT payload FROM cache_rows').get()).toThrow(
        expect.objectContaining({ errcode: 776 })
      )
    } finally {
      readOnly.close()
    }
    expect(readKeyedJsonRows(location)).toEqual(committed)
  })

  it('ignores a consumed or malformed legacy file but imports an atomic downgrade rewrite', () => {
    const legacyPath = join(directory, 'cache.json')
    writeFileSync(legacyPath, '"old"')
    const imported = load(legacyPath)
    expect(imported.value).toBe('old')
    writeKeyedJsonRows({ location, ...imported.baseline, rows: [{ key: 'k', value: 'modern' }] })
    expect(load(legacyPath).value).toBe('modern')
    writeFileSync(legacyPath, 'null')
    expect(load(legacyPath).value).toBe('modern')
    writeFileSync(`${legacyPath}.tmp`, '"old"')
    renameSync(`${legacyPath}.tmp`, legacyPath)
    expect(load(legacyPath).value).toBe('old')
  })
})

function load(legacyPath: string) {
  return hydrateKeyedJsonCache({
    location,
    legacyPath,
    parseLegacy: (value) => (typeof value === 'string' ? value : undefined),
    decodeRows: (rows) => {
      const value = rows[0]?.value
      return typeof value === 'string' ? value : ''
    }
  })
}
