import { parseArgs } from 'node:util'
import { readBaselineExport } from './baseline-export-v1.ts'
import { NOTHING_IMPORTED, importBaseline, importedCoverage } from './baseline-import.ts'
import { readJson } from './json-file.mjs'
import { canonicalJson } from './run-records-v1.ts'
import { buildReport, formatReport } from './run-report.mjs'

const USAGE = `Usage: node config/scripts/harness-benchmark/read-harness-baseline.mjs <baseline.json> [more baselines] [options]

  Imports each baseline in turn, and counts an attempt that is in several of them once.

  --expect <report.json>      Fail unless the first baseline gives this benchmark report.
  --same-as <baseline.json>   Fail unless the first baseline equals this one, observations aside.`

async function readBaseline(file) {
  const reading = readBaselineExport(await readJson(file))
  if (!reading.ok) {
    throw new Error(`${file} cannot be used:\n${reading.problems.join('\n')}`)
  }
  return reading.baseline
}

function fail(message) {
  console.error(message)
  process.exitCode = 1
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { expect: { type: 'string' }, 'same-as': { type: 'string' } }
})
if (positionals.length === 0) {
  throw new Error(USAGE)
}

const baselines = await Promise.all(positionals.map(readBaseline))
let imported = NOTHING_IMPORTED
for (const [index, baseline] of baselines.entries()) {
  const result = importBaseline(imported, baseline)
  if (!result.ok) {
    throw new Error(`${positionals[index]} cannot be imported:\n${result.problems.join('\n')}`)
  }
  imported = result.imported
  console.log(`Import ${index + 1}: ${result.added} added, ${result.duplicates} already there`)
}
for (const arm of importedCoverage(imported).arms) {
  const { armId, planned, scored, exported, withheld } = arm
  console.log(
    `${armId}: ${scored} scored of ${planned} planned, ${exported} exported, ${withheld} withheld`
  )
}

const [first] = baselines
const report = buildReport(first)
console.log(`\nThe first baseline is ${first.coverage.state}.`)
for (const { armId, planned, scored, withheld } of first.coverage.arms) {
  if (withheld > 0) {
    console.log(
      `No rates for ${armId}: ${withheld} of its ${planned} attempts are withheld (${scored} scored).`
    )
  }
}
if (report.arms.length > 0) {
  console.log(`\n${formatReport(report)}`)
}
if (values.expect && canonicalJson(report) !== canonicalJson(await readJson(values.expect))) {
  fail('The baseline gives another report than the expected one.')
}
if (values['same-as']) {
  const other = await readBaseline(values['same-as'])
  if (first.baselineDigest !== other.baselineDigest) {
    fail(`The baselines differ: ${first.baselineDigest} and ${other.baselineDigest}`)
  }
}
