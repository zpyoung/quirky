import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as StoreRecords from './runtime-environment-store-records'
import { encodePairingOffer } from './pairing'
import {
  addEnvironmentFromPairingCode,
  getEnvironmentStorePath,
  markEnvironmentUsed
} from './runtime-environment-store'

let beforeRead: (() => void) | undefined
vi.mock('./runtime-environment-store-records', async (importOriginal) => {
  const actual = await importOriginal<typeof StoreRecords>()
  return {
    ...actual,
    readEnvironmentStoreRecords: (
      ...args: Parameters<typeof actual.readEnvironmentStoreRecords>
    ) => {
      beforeRead?.()
      return actual.readEnvironmentStoreRecords(...args)
    }
  }
})

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'quirky-environment-baseline-'))
})
afterEach(() => {
  beforeRead = undefined
  rmSync(userDataPath, { recursive: true, force: true })
})

const readRecords = () =>
  JSON.parse(readFileSync(getEnvironmentStorePath(userDataPath), 'utf8')).environments

it("keeps a server another process saved between one command's two reads", () => {
  const alpha = addEnvironmentFromPairingCode(userDataPath, {
    name: 'Alpha',
    pairingCode: encodePairingOffer({
      v: 2,
      endpoint: 'wss://server.example/runtime',
      publicKeyB64: Buffer.alloc(32, 1).toString('base64'),
      deviceToken: 'device-token'
    }),
    now: 100
  })
  let reads = 0
  beforeRead = () => {
    // The identity check's second read: the other process's add lands just before it.
    if (++reads === 2) {
      writeFileSync(
        getEnvironmentStorePath(userDataPath),
        JSON.stringify({
          version: 1,
          environments: [...readRecords(), { ...alpha, id: 'other', name: 'Other' }]
        })
      )
    }
  }
  markEnvironmentUsed(userDataPath, alpha.id, { runtimeId: 'runtime-2', now: 1_000_000 })
  expect(readRecords()).toMatchObject([
    { name: 'Alpha', runtimeId: 'runtime-2' },
    { name: 'Other' }
  ])
})
