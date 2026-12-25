import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { loadavg, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { gzipSync } from 'node:zlib'
import { FAULTS } from './injected-faults.mjs'
import { readInstalledCandidate } from './install-candidates.mjs'
import { expectedMatches } from './observed-traces/observed-answers.mjs'
import { candidateOf } from './trial-decision.mjs'
import { describeEnvironment } from './trial-environment.mjs'
import { armsInRound } from './trial-schedule.mjs'
import { createWorkerRuns } from './trial-worker-runs.mjs'
import { openWorkloadSet } from './workload-corpora.mjs'
import { concludeWorkloads } from './workload-decision.mjs'
import { renderWorkloadReport } from './workload-report.mjs'

const rulesFile = join(import.meta.dirname, 'workload-rules.json')
const USAGE =
  'Usage: run-workload-comparison.mjs [--part tuning] [--rounds <n>] [--inject <fault>] [--observe <result of measure-observe-cost.mjs>] <candidates folder> <output folder>'

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      part: { type: 'string', default: 'heldOut' },
      rounds: { type: 'string' },
      observe: { type: 'string' },
      // Breaks the fallback on purpose, to see that the comparison fails.
      inject: { type: 'string' }
    }
  })
  const [candidatesFolder, outputFolder] = positionals.map((path) => resolve(path))
  const isKnownFault = values.inject === undefined || values.inject in FAULTS
  if (!candidatesFolder || !outputFolder || !isKnownFault) {
    throw new Error(USAGE)
  }
  const committed = JSON.parse(readFileSync(rulesFile, 'utf8'))
  const rules = {
    ...committed,
    schedule: { ...committed.schedule, rounds: Number(values.rounds ?? committed.schedule.rounds) }
  }
  mkdirSync(outputFolder, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'workload-comparison-'))
  process.once('exit', () => rmSync(root, { recursive: true, force: true }))
  const started = Date.now()
  const measured = await compare({ root, candidatesFolder, rules, ...values })
  rmSync(root, { recursive: true, force: true })
  measured.teardown.temporaryFolderRemoved = !existsSync(root)
  const observe = values.observe ? JSON.parse(readFileSync(values.observe, 'utf8')) : null
  const results = {
    version: 1,
    part: values.part,
    // A dry run or a shorter one is no evidence for the decision.
    decisive:
      values.part === 'heldOut' &&
      !values.inject &&
      rules.schedule.rounds === committed.schedule.rounds,
    environment: describeEnvironment(rulesFile),
    seconds: Math.round((Date.now() - started) / 1000),
    ...measured,
    observe,
    exportedSpans: observe?.exportedSpans ?? null
  }
  const report = { ...results, ...concludeWorkloads(results) }
  writeFileSync(
    join(outputFolder, 'workload-results.json.gz'),
    gzipSync(JSON.stringify(report), { level: 9 })
  )
  writeFileSync(join(outputFolder, 'workload-report.md'), renderWorkloadReport(report))
  for (const [workload, judged] of Object.entries(report.decision)) {
    const verdicts = Object.entries(judged).map(([name, { verdict }]) => `${name} ${verdict}`)
    console.log(`${workload}: ${verdicts.join(', ')}`)
  }
  if (report.failures.length > 0) {
    console.error(report.failures.join('\n'))
    process.exitCode = 1
  }
}

async function compare({ root, candidatesFolder, rules, part, inject }) {
  const pinned = JSON.parse(
    readFileSync(join(import.meta.dirname, 'observed-traces/expected-matches.json'), 'utf8')
  )
  assert.deepEqual(expectedMatches(part), pinned[part], 'The reference no longer gives these IDs')
  const { arms, rounds, readEvery, ...schedule } = rules.schedule
  const corpora = {}
  const setFiles = {}
  for (const name of Object.keys(rules.sets)) {
    const set = await openWorkloadSet(name, {
      part,
      sampling: rules.sampling,
      limits: rules.product,
      readEvery
    })
    setFiles[name] = join(root, `${name}.json`)
    writeFileSync(setFiles[name], JSON.stringify(set))
    corpora[name] = {
      held: set.held,
      projects: set.projects.length,
      deliveryBytes: set.deliveryBytes,
      importedDeliveries: set.imported.flat().length,
      liveDeliveries: set.live.length,
      distribution: set.distribution,
      matches: set.projects.map(({ matches }) =>
        Object.fromEntries(Object.entries(matches).map(([key, found]) => [key, found.length]))
      )
    }
  }
  const { runWorker, totals } = createWorkerRuns({ root, candidatesFolder, limits: rules.limits })

  const candidates = {}
  const erasedBytes = {}
  for (const name of rules.candidates) {
    candidates[name] =
      name === rules.fallback ? { available: true } : readInstalledCandidate(name, candidatesFolder)
    if (!candidates[name].available) {
      throw new Error(`${name} is unavailable: ${candidates[name].reason}`)
    }
    erasedBytes[name] = await runWorker('erasedBytes', name, { setFile: setFiles.observed })
  }
  const faults = {}
  for (const fault of Object.keys(FAULTS)) {
    const { problems, failure } = await runWorker('workloads', rules.fallback, {
      setFile: setFiles.observed,
      schedule,
      fault
    })
    faults[fault] = { problems, failure }
  }
  console.error('checked the erased bytes and the injected faults')

  const trials = []
  for (let round = 0; round < rounds; round += 1) {
    for (const set of Object.keys(rules.sets)) {
      for (const arm of armsInRound(arms, round)) {
        const [loadBefore] = loadavg()
        const trial = await runWorker('workloads', candidateOf(arm), {
          setFile: setFiles[set],
          schedule,
          unsupported: rules.declaredUnsupported[candidateOf(arm)],
          fault: arm === rules.fallback ? inject : undefined
        })
        trials.push({ set, arm, round, loadBefore, ...trial })
      }
    }
    console.error(`measured round ${round + 1} of ${rounds}`)
  }
  return { rules, corpora, candidates, erasedBytes, faults, trials, teardown: totals }
}

await main()
