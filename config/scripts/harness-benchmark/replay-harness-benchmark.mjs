import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { canonicalJson, readRunRecordsExport } from './run-records-v1.ts'
import { buildReport, formatReport } from './run-report.mjs'

const USAGE = `Usage: node config/scripts/harness-benchmark/replay-harness-benchmark.mjs <run-records.json> [options]

  --expect <report.json>              Fail unless the replay gives this report.
  --same-outcomes-as <records.json>   Fail unless every attempt of this other run ended the same.`

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))

async function readRecords(file) {
  const reading = readRunRecordsExport(await readJson(file))
  if (!reading.ok) {
    throw new Error(`${file} cannot be used:\n${reading.problems.join('\n')}`)
  }
  return reading.export
}

/** What each attempt came to, without its times or anything about the machine it ran on. */
const outcomesOf = ({ corpus, records }) =>
  new Map([
    ['corpus', corpus.corpusDigest],
    ...records.map((record) => {
      const { armId, taskId, repetition, status, reason, firstPass, final } = record
      const { interventions, modelsServed, usage, cost } = record
      return [
        `${armId} ${taskId} ${repetition}`,
        canonicalJson({
          status,
          reason,
          firstPass,
          final,
          interventions,
          modelsServed,
          usage,
          cost
        })
      ]
    })
  ])

function differences(left, right) {
  const [first, second] = [outcomesOf(left), outcomesOf(right)]
  return [...new Set([...first.keys(), ...second.keys()])].filter(
    (key) => first.get(key) !== second.get(key)
  )
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { expect: { type: 'string' }, 'same-outcomes-as': { type: 'string' } }
})
if (positionals.length !== 1) {
  throw new Error(USAGE)
}

const runRecords = await readRecords(positionals[0])
const report = buildReport(runRecords)
console.log(formatReport(report))
if (values.expect && canonicalJson(report) !== canonicalJson(await readJson(values.expect))) {
  console.error('The replayed report differs from the expected one.')
  process.exitCode = 1
}
if (values['same-outcomes-as']) {
  const different = differences(runRecords, await readRecords(values['same-outcomes-as']))
  if (different.length > 0) {
    console.error(`These ended differently: ${different.join(', ')}`)
    process.exitCode = 1
  }
}
