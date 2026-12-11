import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { createBrowserProfileSiteStore } from './browser-profile-site-store'

vi.mock('electron', () => ({ app: {} }))

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-browser-site-store-'))
  const fileName = 'sites.json'
  const path = join(directory, fileName)
  const store = createBrowserProfileSiteStore({
    fileName,
    description: 'test site settings',
    parseEntry: (value) => (typeof value === 'string' ? value : null)
  })
  store.configure(directory)
  return { directory, path, store }
}

it.each(['{"profiles":', '{"profiles":[]}'])(
  'backs up and preserves an invalid site store (%s)',
  (raw) => {
    const { directory, path, store } = fixture()
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      writeFileSync(path, raw)
      store.set('other', 'https://new.test', 'allow')
      expect(readFileSync(path, 'utf8')).toBe(raw)
      expect(readFileSync(`${path}.bak`, 'utf8')).toBe(raw)
    } finally {
      log.mockRestore()
      rmSync(directory, { recursive: true, force: true })
    }
  }
)

it('retries after a read error without losing another profile on the next save', () => {
  const { directory, path, store } = fixture()
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    mkdirSync(path)
    store.set('other', 'https://new.test', 'not saved')
    rmSync(path, { recursive: true })
    const existing = { work: { 'https://existing.test': 'block' } }
    writeFileSync(path, JSON.stringify({ version: 1, profiles: existing }))

    store.set('other', 'https://new.test', 'allow')

    expect(JSON.parse(readFileSync(path, 'utf8')).profiles).toEqual({
      ...existing,
      other: { 'https://new.test': 'allow' }
    })
  } finally {
    log.mockRestore()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('creates a store when no previous file exists', () => {
  const { directory, path, store } = fixture()
  try {
    store.set('default', 'https://new.test', 'allow')
    expect(JSON.parse(readFileSync(path, 'utf8')).profiles).toEqual({
      default: { 'https://new.test': 'allow' }
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
