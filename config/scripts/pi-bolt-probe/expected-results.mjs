import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { resultsFileName } from './probe-results.mjs'

const HEADER_FIELDS = ['formatVersion', 'piBoltVersion', 'piVersion', 'platform', 'extensionBuild']

const outcomeOf = (check) => {
  if (!check) {
    return 'no result'
  }
  const { status, expected, actual, reason } = check
  const detail = expected ? `expected: ${expected}; got: ${actual}` : reason
  return detail ? `${status} (${detail})` : status
}

function readResults(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

/**
 * The results committed for this version and platform, and the first format's results for the
 * version, which were recorded on one Mac and stay as its regression baseline. Either can be null.
 */
export function readExpectedResults(directory, versions) {
  return {
    recorded: readResults(path.join(directory, resultsFileName(versions))),
    baseline: readResults(path.join(directory, `${versions.piBoltVersion}.json`))
  }
}

function checkDifferences(expected, actual, label) {
  const ids = new Set([...expected, ...actual].map(({ id }) => id))
  return [...ids].flatMap((id) => {
    const [before, after] = [expected, actual].map((checks) =>
      outcomeOf(checks.find((check) => check.id === id))
    )
    return before === after ? [] : [`${id}: ${label} ${before}, this run says ${after}`]
  })
}

/** One line for each way a run differs from what was committed; empty when it matches. */
export function resultDifferences({ recorded, baseline }, results) {
  if (!recorded) {
    return [`no results are committed for ${resultsFileName(results)}`]
  }
  const header = HEADER_FIELDS.filter((field) => recorded[field] !== results[field]).map(
    (field) => `${field}: committed ${recorded[field]}, this run says ${results[field]}`
  )
  const modules =
    JSON.stringify(recorded.modules) === JSON.stringify(results.modules)
      ? []
      : ['modules: the committed availability of at least one module differs']
  // a paid check depends on an account, so only the stand-in's results can be held to the baseline
  const local = (baseline?.checks ?? []).filter(({ model }) => model !== 'claude')
  const localIds = new Set(local.map(({ id }) => id))
  return [
    ...header,
    ...checkDifferences(recorded.checks, results.checks, 'committed'),
    ...modules,
    ...checkDifferences(
      local,
      results.checks.filter(({ id }) => localIds.has(id)),
      'the baseline has'
    )
  ]
}
