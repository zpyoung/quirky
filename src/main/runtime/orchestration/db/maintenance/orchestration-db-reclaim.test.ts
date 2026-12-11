import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import {
  convertLegacyOrchestrationDb,
  reclaimOrchestrationDbPages
} from './orchestration-db-reclaim'

it.for(['incremental', 'legacy'] as const)(
  'preserves live connections across %s file maintenance',
  (mode, { skip }) => {
    const dir = mkdtempSync(join(tmpdir(), 'quirky-orchestration-reclaim-'))
    const path = join(dir, 'orchestration.db')
    const original = new Database(path)
    try {
      const version = String(original.prepare('SELECT sqlite_version() AS version').get()?.version)
      const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
      if (major < 3 || (major === 3 && (minor < 51 || (minor === 51 && patch < 3)))) {
        skip(true, 'requires a SQLite build with the concurrent WAL reset fix')
        return
      }
      original.exec(`PRAGMA auto_vacuum = ${mode === 'legacy' ? 'NONE' : 'INCREMENTAL'}; PRAGMA journal_mode = WAL;
      CREATE TABLE history(value);
      INSERT INTO history VALUES ('kept'), (zeroblob(5 * 1024 * 1024));
      DELETE FROM history WHERE typeof(value) = 'blob';`)
      const free = Number(original.pragma('freelist_count', { simple: true }))
      const background = new Database(path, { fileMustExist: true, timeout: 0 })
      try {
        if (mode === 'legacy') {
          expect(convertLegacyOrchestrationDb(background, path)).toBe(true)
          expect(original.pragma('auto_vacuum', { simple: true })).toBe(2)
        } else {
          expect(reclaimOrchestrationDbPages(background)).toBe(true)
        }
        expect(Number(original.pragma('freelist_count', { simple: true }))).toBeLessThan(free)
        original.exec("INSERT INTO history VALUES ('new')")
        expect(background.prepare('SELECT value FROM history ORDER BY value').all()).toEqual([
          { value: 'kept' },
          { value: 'new' }
        ])
        expect(background.pragma('integrity_check', { simple: true })).toBe('ok')
      } finally {
        background.close()
      }
    } finally {
      original.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
