import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createNodeE2EEV2HostLatchStore,
  REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME
} from './remote-runtime-e2ee-v2-host-latch'
import * as secureFile from './secure-file'

let dir = ''
let filePath = ''
let receiptPath = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'quirky-e2ee-v2-latch-store-'))
  filePath = join(dir, REMOTE_RUNTIME_E2EE_V2_HOSTS_FILENAME)
  receiptPath = `${filePath}.fail-closed`
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

function historicalWrite(hosts: string[]): void {
  secureFile.writeSecureJsonFile(filePath, { version: 1, hosts })
}

function writePreviouslyApprovedScope(): void {
  const approved = {
    version: 1,
    hosts: ['known-v2'],
    failClosed: true,
    released: ['verified-legacy']
  }
  secureFile.writeSecureJsonFile(receiptPath, approved)
  secureFile.writeSecureJsonFile(filePath, approved)
}

describe('E2EE v2 host latch store', () => {
  it('backs up unreadable bytes and holds all hosts even after an older writer replaces them', () => {
    const bytes = Buffer.from([0xff, 0xc3])
    writeFileSync(filePath, bytes)

    const store = createNodeE2EEV2HostLatchStore(filePath)
    expect(store.isLatched('host-a')).toBe(true)
    const backups = readdirSync(dir).filter((name) => name.includes('.unreadable-'))
    expect(
      backups.map((name) => Buffer.from(readFileSync(join(dir, name), 'utf8'), 'base64'))
    ).toEqual([bytes])
    expect(readFileSync(filePath)).toEqual(bytes)

    historicalWrite([])
    const restarted = createNodeE2EEV2HostLatchStore(filePath)
    expect(restarted.isLatched('host-b')).toBe(true)
    expect(restarted.beginLegacyStatusCheck('host-b')).toBeNull()
  })

  it('retains only witnessed releases and unions old host lists across subsequent reads', () => {
    writePreviouslyApprovedScope()
    const current = createNodeE2EEV2HostLatchStore(filePath)
    expect(current.isLatched('verified-legacy')).toBe(false)

    historicalWrite(['older-writer'])
    const restarted = createNodeE2EEV2HostLatchStore(filePath)
    expect(restarted.isLatched('known-v2')).toBe(true)
    expect(restarted.isLatched('unseen')).toBe(true)
    expect(restarted.isLatched('verified-legacy')).toBe(false)
    expect(restarted.isLatched('older-writer')).toBe(true)

    historicalWrite(['verified-legacy'])
    expect(current.isLatched('verified-legacy')).toBe(true)
    historicalWrite([])
    expect(createNodeE2EEV2HostLatchStore(filePath).isLatched('verified-legacy')).toBe(true)
    expect(restarted.isLatched('older-writer')).toBe(true)
  })

  it('retains a v2-only pin after an older writer overwrites the list with an empty snapshot', () => {
    createNodeE2EEV2HostLatchStore(filePath).latch('known-v2')
    historicalWrite([])

    const restarted = createNodeE2EEV2HostLatchStore(filePath)
    expect(restarted.isLatched('known-v2')).toBe(true)
    expect(restarted.isLatched('unseen')).toBe(false)
  })

  it('holds a v1 sidecar-only scope that lacks a witnessed commit', () => {
    writePreviouslyApprovedScope()
    historicalWrite([])

    const store = createNodeE2EEV2HostLatchStore(filePath)
    expect(store.isLatched('verified-legacy')).toBe(true)
    expect(store.beginLegacyStatusCheck('verified-legacy')).toBeNull()
  })

  it('does not recover release authority from an untrusted file', () => {
    writePreviouslyApprovedScope()
    const store = createNodeE2EEV2HostLatchStore(filePath)
    expect(store.isLatched('verified-legacy')).toBe(false)
    chmodSync(receiptPath, 0o666)

    expect(store.isLatched('verified-legacy')).toBe(true)
    expect(store.beginLegacyStatusCheck('verified-legacy')).toBeNull()
    expect(createNodeE2EEV2HostLatchStore(filePath).isLatched('verified-legacy')).toBe(true)
  })

  it('will not release a pin using a status check superseded by another v2 authentication', () => {
    const store = createNodeE2EEV2HostLatchStore(filePath)
    store.latch('known-v2')
    const check = store.beginLegacyStatusCheck('known-v2')
    expect(check?.isCurrent()).toBe(true)

    createNodeE2EEV2HostLatchStore(filePath).latch('known-v2')
    expect(check?.isCurrent()).toBe(false)
    expect(check?.release()).toBe(false)
    expect(createNodeE2EEV2HostLatchStore(filePath).isLatched('known-v2')).toBe(true)
  })

  it.each(['projection', 'commit'])(
    'holds every exception if the %s write does not publish',
    (stage) => {
      writePreviouslyApprovedScope()
      const store = createNodeE2EEV2HostLatchStore(filePath)
      const check = store.beginLegacyStatusCheck('known-v2')
      expect(check?.isCurrent()).toBe(true)

      const write = secureFile.writeDurableSecureJsonFile
      const interrupted = vi
        .spyOn(secureFile, 'writeDurableSecureJsonFile')
        .mockImplementation((path, value, options) => {
          if (
            (stage === 'projection' && path === filePath) ||
            (stage === 'commit' &&
              path === receiptPath &&
              !!value &&
              typeof value === 'object' &&
              'held' in value &&
              !value.held)
          ) {
            throw new Error('Fixture stops before atomic publication')
          }
          return write(path, value, options)
        })
      expect(check?.release()).toBe(false)
      interrupted.mockRestore()

      historicalWrite([])
      const restarted = createNodeE2EEV2HostLatchStore(filePath)
      expect(restarted.isLatched('known-v2')).toBe(true)
      expect(restarted.isLatched('verified-legacy')).toBe(true)
      expect(restarted.isLatched('unseen')).toBe(true)
      expect(restarted.beginLegacyStatusCheck('known-v2')).toBeNull()
    }
  )

  it('never evicts a latched host, however many are latched', () => {
    const hosts = Array.from({ length: 1_000 }, (_, index) => `host-${index}`)
    historicalWrite(hosts.slice(1))
    createNodeE2EEV2HostLatchStore(filePath).latch(hosts[0]!)
    historicalWrite([])

    const restarted = createNodeE2EEV2HostLatchStore(filePath)
    expect(hosts.every((host) => restarted.isLatched(host))).toBe(true)
    expect(restarted.isLatched('never-seen')).toBe(false)
  })
})
