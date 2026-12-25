import { writeFileSync } from 'node:fs'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { createTrialCorpus, digestOf } from './trial-corpus.mjs'
import { referenceFor } from './trial-expectations.mjs'

const PINNED_FILE = new URL('./pinned-corpus.json', import.meta.url)

function countBy(values) {
  const counts = {}
  for (const value of values) {
    counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
}

/** What the corpus is and what the contract says about it, small enough to review. */
export async function describeTrialCorpus() {
  const { deliveries } = createTrialCorpus()
  const { receipts, coverage, answers } = await referenceFor(deliveries)
  return {
    sha256: digestOf(deliveries),
    deliveries: deliveries.length,
    receipts: countBy(
      receipts.map(({ status, reason }) => (reason ? `${status}: ${reason}` : status))
    ),
    missingRanges: coverage.missing.length,
    scopes: answers.map(({ scope, events, matches }) => ({
      ...scope,
      events: events.length,
      historySha256: digestOf(events),
      matches: Object.fromEntries(
        Object.entries(matches).map(([name, records]) => [
          name,
          records.map(({ run, attempt, nodes }) => [run, attempt, ...nodes].join(' '))
        ])
      )
    }))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(PINNED_FILE, `${JSON.stringify(await describeTrialCorpus())}\n`)
}
