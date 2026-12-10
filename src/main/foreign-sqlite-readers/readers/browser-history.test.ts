import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readBrowserHistoryDatabase } from './browser-history'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quirky-browser-history-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('reads committed Chromium WAL entries, strips HTTP credentials and excludes hidden/non-web rows', () => {
  const path = join(root, 'History')
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, hidden INTEGER, last_visit_time INTEGER);
      INSERT INTO urls VALUES
        (1, 'https://user:pass@example.test/', 'Work', 4, 0, 13344473600000000),
        (2, 'https://example.test/hidden', '', 1, 1, 13344473600000001),
        (3, 'file:///private', '', 1, 0, 13344473600000002);`)
    expect(readBrowserHistoryDatabase(path, 'chromium')).toEqual({
      status: 'ok',
      skippedCount: 1,
      entries: [
        {
          url: 'https://example.test/',
          normalizedUrl: 'https://example.test',
          title: 'Work',
          lastVisitedAt: 1_700_000_000_000,
          visitCount: 4
        }
      ]
    })
    expect(readdirSync(root).sort()).toEqual(['History', 'History-shm', 'History-wal'])
  } finally {
    db.close()
  }
})

it('retains only the latest 1,000 distinct sites from Firefox', () => {
  const path = join(root, 'places.sqlite')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, visit_count INTEGER, hidden INTEGER, last_visit_date INTEGER);
    WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id + 1 FROM ids WHERE id < 1001)
    INSERT INTO moz_places SELECT id, 'https://example.test/' || id, '', 3, 0, 1700000000000000 + id * 1000 FROM ids;`)
  db.close()
  const result = readBrowserHistoryDatabase(path, 'firefox')
  expect(result.status).toBe('ok')
  if (result.status !== 'ok') {
    return
  }
  expect(result.entries).toHaveLength(1_000)
  expect(result.entries[0]).toMatchObject({
    url: 'https://example.test/1001',
    lastVisitedAt: 1_700_000_001_001,
    visitCount: 3
  })
  expect(result.entries.at(-1)?.url).toBe('https://example.test/2')
})

it('uses Safari’s latest visit and its latest nonempty title', () => {
  const path = join(root, 'History.db')
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE history_items (id INTEGER PRIMARY KEY, url TEXT, visit_count INTEGER);
    CREATE TABLE history_visits (id INTEGER PRIMARY KEY, history_item INTEGER, visit_time REAL, title TEXT);
    INSERT INTO history_items VALUES (1, 'https://example.test/', 2);
    INSERT INTO history_visits VALUES (1, 1, 721692800, 'Example'), (2, 1, 721692800.5, '');`)
  db.close()
  expect(readBrowserHistoryDatabase(path, 'safari')).toMatchObject({
    status: 'ok',
    entries: [{ title: 'Example', lastVisitedAt: 1_700_000_000_500, visitCount: 2 }]
  })
})
