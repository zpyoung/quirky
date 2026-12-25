import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  CANDIDATE_PINS,
  installCandidate,
  matchesIntegrity,
  readInstalledCandidate
} from './install-candidates.mjs'

const OTHER_DIGEST = `sha256-${'0'.repeat(64)}`
let candidates

beforeEach(() => {
  candidates = mkdtempSync(join(tmpdir(), 'trace-trial-candidates-'))
})
afterEach(() => rmSync(candidates, { recursive: true, force: true }))

it('accepts an archive only with its pinned digest', () => {
  const bytes = Buffer.from('archive')
  const digest = (algorithm, encoding) => createHash(algorithm).update(bytes).digest(encoding)
  for (const integrity of [
    `sha512-${digest('sha512', 'base64')}`,
    `sha256-${digest('sha256', 'hex')}`
  ]) {
    expect(matchesIntegrity(bytes, integrity)).toBe(true)
    expect(matchesIntegrity(Buffer.from('other archive'), integrity)).toBe(false)
  }
})

it('says why a candidate is unavailable, and keeps none of its files', async () => {
  expect(readInstalledCandidate('duckdb', candidates)).toEqual({
    available: false,
    reason: 'not_installed'
  })
  for (const [reason, url] of [
    ['digest_mismatch', 'data:,archive'],
    ['download_failed', 'http://127.0.0.1:1/']
  ]) {
    const pin = {
      ...CANDIDATE_PINS.duckdb,
      archives: [{ url, integrity: OTHER_DIGEST, folder: 'package' }]
    }
    await installCandidate('duckdb', pin, candidates)
    expect(readInstalledCandidate('duckdb', candidates)).toEqual({ available: false, reason })
    expect(readdirSync(join(candidates, 'duckdb'))).toEqual(['install.json'])
  }
})
