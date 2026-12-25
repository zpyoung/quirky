import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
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
