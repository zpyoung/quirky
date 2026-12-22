import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  getCodexTrustGrantLedgerPath,
  readCodexTrustGrantLedgerHome,
  removeCodexTrustGrantLedgerHome
} from './codex-trust-grant-ledger'
import { seedCodexTrustGrantLedgerHome } from './codex-trust-grant-ledger.test-fixture'

let userDataDir: string
let previousUserDataPath: string | undefined

beforeEach(() => {
  userDataDir = mkdtempSync(join(tmpdir(), 'quirky-trust-ledger-'))
  previousUserDataPath = process.env.QUIRKY_USER_DATA_PATH
  process.env.QUIRKY_USER_DATA_PATH = userDataDir
})

afterEach(() => {
  if (previousUserDataPath === undefined) {
    delete process.env.QUIRKY_USER_DATA_PATH
  } else {
    process.env.QUIRKY_USER_DATA_PATH = previousUserDataPath
  }
  rmSync(userDataDir, { recursive: true, force: true })
})

describe('codex trust grant ledger', () => {
  it('reads per-home grant records and isolates homes', () => {
    const managedHome = join(userDataDir, 'codex-runtime-home', 'home')
    const otherHome = join(userDataDir, 'other-home')
    seedCodexTrustGrantLedgerHome(managedHome, {
      entries: { 'k1:session_start:0:0': { signature: 'sig-1', trustedHash: 'sha256:a' } }
    })
    seedCodexTrustGrantLedgerHome(otherHome, {
      entries: { 'k2:stop:0:0': { signature: 'sig-2', trustedHash: 'sha256:b' } }
    })

    expect(readCodexTrustGrantLedgerHome(managedHome)?.entries['k1:session_start:0:0']).toEqual({
      signature: 'sig-1',
      trustedHash: 'sha256:a'
    })

    removeCodexTrustGrantLedgerHome(managedHome)
    expect(readCodexTrustGrantLedgerHome(managedHome)).toBeNull()
    expect(readCodexTrustGrantLedgerHome(otherHome)).not.toBeNull()
  })

  it('tolerates a corrupt ledger file', () => {
    const home = join(userDataDir, 'codex-runtime-home', 'home')
    mkdirSync(dirname(getCodexTrustGrantLedgerPath()), { recursive: true })
    writeFileSync(getCodexTrustGrantLedgerPath(), 'not-json{{{')
    expect(readCodexTrustGrantLedgerHome(home)).toBeNull()
    expect(() => removeCodexTrustGrantLedgerHome(home)).not.toThrow()
  })
})
