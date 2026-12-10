import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as SecureFile from './secure-file'
import { encodePairingOffer } from './pairing'
import {
  RuntimeEnvironmentStoreError,
  addEnvironmentFromPairingCode,
  getEnvironmentStorePath,
  markEnvironmentUsed
} from './runtime-environment-store'

let otherProcessSaves: (() => void) | undefined
vi.mock('./secure-file', async (importOriginal) => {
  const actual = await importOriginal<typeof SecureFile>()
  return {
    ...actual,
    writeSecureFile: (...args: Parameters<typeof actual.writeSecureFile>) => {
      otherProcessSaves?.()
      return actual.writeSecureFile(...args)
    }
  }
})

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'quirky-environment-conflict-'))
})
afterEach(() => {
  otherProcessSaves = undefined
  rmSync(userDataPath, { recursive: true, force: true })
})

const readRecords = () =>
  JSON.parse(readFileSync(getEnvironmentStorePath(userDataPath), 'utf8')).environments

function markUsedWhileOtherProcessAdds(times: number): void {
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
  let added = 0
  otherProcessSaves = () => {
    if (added < times) {
      const name = `Other ${++added}`
      const environments = [...readRecords(), { ...alpha, id: name, name }]
      writeFileSync(
        getEnvironmentStorePath(userDataPath),
        JSON.stringify({ version: 1, environments })
      )
    }
  }
  markEnvironmentUsed(userDataPath, alpha.id, { now: 1_000_000 })
}

it('keeps a server another process saved between this read and this publish', () => {
  markUsedWhileOtherProcessAdds(1)
  expect(readRecords()).toMatchObject([
    { name: 'Alpha', lastUsedAt: 1_000_000 },
    { name: 'Other 1', lastUsedAt: null }
  ])
})

it('fails without overwriting when every attempt loses the race', () => {
  expect(() => markUsedWhileOtherProcessAdds(4)).toThrow(RuntimeEnvironmentStoreError)
  expect(readRecords()).toMatchObject([
    { name: 'Alpha', lastUsedAt: null },
    { name: 'Other 1' },
    { name: 'Other 2' },
    { name: 'Other 3' },
    { name: 'Other 4' }
  ])
})
