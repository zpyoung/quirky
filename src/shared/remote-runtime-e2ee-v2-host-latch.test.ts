import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createNodeE2EEV2HostLatchStore,
  REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME
} from './remote-runtime-e2ee-v2-host-latch'

let dir = ''
let filePath = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'quirky-e2ee-v2-latch-store-'))
  filePath = join(dir, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

describe('E2EE v2 host latch store', () => {
  it('treats an unreadable list as every host latched, quarantines it, and keeps that across restarts', () => {
    writeFileSync(filePath, '{"hosts": [')

    const store = createNodeE2EEV2HostLatchStore(filePath)
    expect(store.isLatched('host-a')).toBe(true)
    expect(readdirSync(dir).some((name) => name.includes('.unreadable-'))).toBe(true)

    // Only the host's own status releases it; the release and the mode survive a restart.
    store.unlatch('host-a')
    const restarted = createNodeE2EEV2HostLatchStore(filePath)
    expect(restarted.isLatched('host-a')).toBe(false)
    expect(restarted.isLatched('host-b')).toBe(true)
    restarted.latch('host-a')
    expect(createNodeE2EEV2HostLatchStore(filePath).isLatched('host-a')).toBe(true)
  })

  it('keeps fail-closed state and releases when an older process rewrites the host list', () => {
    writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        hosts: ['known-v2'],
        failClosed: true,
        released: ['verified-legacy']
      })
    )
    expect(createNodeE2EEV2HostLatchStore(filePath).isLatched('verified-legacy')).toBe(false)

    writeFileSync(filePath, JSON.stringify({ version: 1, hosts: ['known-v2', 'older-writer'] }))
    const restarted = createNodeE2EEV2HostLatchStore(filePath)
    expect(restarted.isLatched('unseen')).toBe(true)
    expect(restarted.isLatched('verified-legacy')).toBe(false)
    expect(restarted.isLatched('older-writer')).toBe(true)
  })

  it('never evicts a latched host, however many are latched', () => {
    const store = createNodeE2EEV2HostLatchStore(filePath)
    const hosts = Array.from({ length: 1_000 }, (_, index) => `host-${index}`)
    for (const host of hosts) {
      store.latch(host)
    }

    const restarted = createNodeE2EEV2HostLatchStore(filePath)
    expect(hosts.every((host) => restarted.isLatched(host))).toBe(true)
    expect(restarted.isLatched('never-seen')).toBe(false)
  })
})
