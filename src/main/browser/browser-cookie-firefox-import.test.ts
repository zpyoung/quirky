import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeSqlite from 'node:sqlite'

const sqliteHandles = vi.hoisted(() => ({ open: 0 }))

vi.mock('electron', () => ({ app: {}, session: {} }))
vi.mock('./browser-cookie-import-diagnostics', () => ({ diag: vi.fn() }))

vi.mock('node:sqlite', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeSqlite>()
  class TrackedDatabaseSync extends actual.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof actual.DatabaseSync>) {
      super(...args)
      sqliteHandles.open += 1
    }

    override close(): void {
      super.close()
      sqliteHandles.open -= 1
    }
  }
  return { ...actual, DatabaseSync: TrackedDatabaseSync }
})

const fs = await vi.importActual<typeof NodeFs>('node:fs')
const sqlite = await vi.importActual<typeof NodeSqlite>('node:sqlite')
const { tmpdir } = await import('node:os')
const { join } = await import('node:path')
const { importCookiesFromFirefox } = await import('./browser-cookie-firefox-import')

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'quirky-firefox-import-test-'))
  sqliteHandles.open = 0
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

it('closes the source database when the Firefox cookie table is missing', async () => {
  const cookiesPath = join(root, 'cookies.sqlite')
  const source = new sqlite.DatabaseSync(cookiesPath)
  source.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)')
  source.close()

  const result = await importCookiesFromFirefox(
    {
      family: 'firefox',
      label: 'Firefox',
      cookiesPath,
      profiles: [],
      selectedProfile: 'default'
    },
    'persist:test',
    {}
  )

  expect(result).toMatchObject({ ok: false })
  expect(sqliteHandles.open).toBe(0)
  expect(fs.readdirSync(root)).toEqual(['cookies.sqlite'])
})
