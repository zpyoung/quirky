import { parseArgs } from 'node:util'
import { readBaselineExport } from './baseline-export-v1.ts'
import { readJson, saveJson } from './json-file.mjs'
import { redactBaseline } from './redacted-baseline.mjs'
import { loadCorpus } from './task-corpus.mjs'

const USAGE = `Usage: node config/scripts/harness-benchmark/export-harness-baseline.mjs <run-records.json> --out <baseline.json>

  Writes the part of a finished run that may leave this machine, and says what it held back.`

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { out: { type: 'string' } }
})
if (positionals.length !== 1 || !values.out) {
  throw new Error(USAGE)
}

const baseline = redactBaseline(await readJson(positionals[0]), loadCorpus())
const reading = readBaselineExport(baseline)
if (!reading.ok) {
  throw new Error(`The baseline would not be readable:\n${reading.problems.join('\n')}`)
}
await saveJson(values.out, baseline)
for (const { armId, withheldBecause } of baseline.withheld.arms) {
  console.log(`Withheld the configuration of ${armId}: ${withheldBecause}`)
}
for (const { recordId, armId, withheldBecause } of baseline.withheld.records) {
  console.log(`Withheld ${recordId} of ${armId}: ${withheldBecause}`)
}
console.log(
  `${baseline.coverage.state}: ${baseline.records.length} attempts exported, ` +
    `${baseline.withheld.records.length} withheld, digest ${baseline.baselineDigest}`
)
