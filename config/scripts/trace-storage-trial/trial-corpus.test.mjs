import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { matchesIntegrity, readInstalledCandidate } from './install-candidates.mjs'
import { describeTrialCorpus } from './pin-trial-corpus.mjs'
import { createTrialCorpus, TRIAL_PATTERNS, TRIAL_SCOPES } from './trial-corpus.mjs'
import { plantedMatches, referenceFor } from './trial-expectations.mjs'

const pinned = JSON.parse(readFileSync(new URL('./pinned-corpus.json', import.meta.url), 'utf8'))

it('generates the pinned corpus, and the reference still answers it the same way', async () => {
  expect(await describeTrialCorpus()).toEqual(pinned)
})

it('finds every planted record with the reference matcher and no near-match', async () => {
  const { deliveries, planted } = createTrialCorpus()
  const { answers } = await referenceFor(deliveries)
  for (const index of TRIAL_SCOPES.keys()) {
    for (const pattern of Object.keys(TRIAL_PATTERNS)) {
      expect(answers[index].matches[pattern], pattern).toEqual(
        plantedMatches(planted, index, pattern)
      )
    }
  }
})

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

it('records a candidate that was not installed as unavailable', () => {
  const folder = mkdtempSync(join(tmpdir(), 'trace-storage-candidates-'))
  try {
    expect(readInstalledCandidate('trajectdb', folder)).toEqual({
      available: false,
      reason: 'not_installed'
    })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
