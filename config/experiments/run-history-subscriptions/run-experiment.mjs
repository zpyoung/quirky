import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { runProcessSync } from '@quirky/process-host'
import { build } from 'esbuild'
import { renderSummary } from './job-summary.mjs'
import { decideModules } from './module-decisions.mjs'
import { measureFootprint } from './module-footprint.mjs'
import { aggregateTrials, findUnrepeatedMetrics, replayMetrics } from './trial-statistics.mjs'

const ROOT = import.meta.dirname
const REPOSITORY = resolve(ROOT, '../../..')
const TRIAL = join(ROOT, 'dist', 'trial.mjs')
const TRIAL_TIMEOUT_MS = 180_000
const MAX_TRIAL_OUTPUT_BYTES = 128 * 1024 * 1024

const { values: options } = parseArgs({
  options: {
    trials: { type: 'string', default: '5' },
    out: { type: 'string', default: join(ROOT, 'dist', 'results') }
  }
})
const trialCount = Number(options.trials)
if (!Number.isInteger(trialCount) || trialCount < 3) {
  throw new Error('--trials must be a whole number of at least 3')
}

const readJson = (file) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'))

function git(args) {
  return runProcessSync({ program: 'git', args, cwd: REPOSITORY })
}

/** Every trial gets a new process, so no arm inherits another's heap or compiled code. */
function runTrial(mode, arm = '', runs = 0) {
  const result = runProcessSync({
    program: process.execPath,
    args: ['--expose-gc', '--no-warnings', TRIAL, mode, arm, String(runs)],
    timeoutMs: TRIAL_TIMEOUT_MS,
    maxOutputBytes: MAX_TRIAL_OUTPUT_BYTES
  })
  if (result.code !== 0) {
    const reason = result.timedOut ? 'timed out' : result.stderr
    throw new Error(`${mode} ${arm} ${runs} failed: ${reason}`)
  }
  return JSON.parse(result.stdout)
}

function progress(message) {
  console.log(`[${(performance.now() / 1000).toFixed(0)}s] ${message}`)
}

function saveJson(name, value) {
  writeFileSync(join(options.out, name), `${JSON.stringify(value)}\n`)
}

function checkWorkloads() {
  return fixtures.workloads.map(({ runs, sha256 }) => {
    const { sha256: actual, workload } = runTrial('workload', '', runs)
    saveJson(`workload-${runs}.json`, workload)
    return {
      arm: 'all',
      runs,
      name: 'dataset matches its committed digest',
      passed: actual === sha256,
      detail: actual
    }
  })
}

/** Its library brings Chord, outside the app's workspace and lockfile; docs/reference/pi-durable-decision.md. */
const PI_DURABLE_PLUGIN = 'plugins/pi-durable'

/** Outside this experiment and that plugin, Chord may be written about but not used. */
function checkChordIsolation() {
  const experiment = ROOT.slice(REPOSITORY.length + 1)
  const found = git([
    'grep',
    '-l',
    '-F',
    '@earendil-works/chord',
    '--',
    '.',
    `:!${experiment}`,
    `:!${PI_DURABLE_PLUGIN}`,
    ':!docs'
  ])
  return {
    arm: 'all',
    runs: null,
    name: 'no Chord import or dependency outside this experiment and the Pi Durable plugin',
    // git grep exits 1 when nothing matches.
    passed: found.code === 1,
    detail: `${found.stdout}${found.stderr}`.trim().replaceAll('\n', ', ')
  }
}

function runGates(arms) {
  const { checks } = results
  checks.push(checkChordIsolation(), ...checkWorkloads())
  const label = (arm, runs) => (entry) => ({ arm, runs, ...entry })
  for (const arm of arms.subscriptions) {
    const stalled = runTrial('stall', arm)
    checks.push(...stalled.checks.map(label(arm, null)))
    for (const { runs } of fixtures.workloads) {
      checks.push(...runTrial('check', arm, runs).checks.map(label(arm, runs)))
    }
    progress(`checked ${arm}`)
  }
  checks.push(...runTrial('check-sharing').checks.map(label('live-run', null)))
  checks.push(...runTrial('check-output').checks.map(label('output', null)))
}

/** Starts each round with a different arm, so runner drift does not favour one of them. */
function rotated(arms, round) {
  const offset = round % arms.length
  return [...arms.slice(offset), ...arms.slice(0, offset)]
}

function runTimedTrials(arms) {
  const { trials } = results
  for (let round = 0; round < trialCount; round += 1) {
    for (const { runs } of fixtures.workloads) {
      for (const arm of rotated(arms.subscriptions, round)) {
        const raw = runTrial('measure', arm, runs)
        trials.push({ round, arm, runs, metrics: replayMetrics(raw), raw })
      }
    }
    for (const arm of rotated(arms.outputs, round)) {
      const raw = runTrial('measure-output', arm)
      trials.push({ round, arm, runs: 0, metrics: raw, raw })
    }
    progress(`finished round ${round + 1} of ${trialCount}`)
  }
}

async function runExperiment() {
  const arms = runTrial('list')
  runGates(arms)
  if (!results.checks.every((entry) => entry.passed)) {
    return
  }
  results.footprint = await measureFootprint()
  progress('measured sizes and compatibility')
  runTimedTrials(arms)
  results.aggregates = aggregateTrials(results.trials)
  results.unrepeated = findUnrepeatedMetrics(results.aggregates)
  results.decisions = decideModules(criteria, results.aggregates, results.footprint)
}

rmSync(options.out, { recursive: true, force: true })
mkdirSync(options.out, { recursive: true })
await build({
  entryPoints: [join(ROOT, 'src/trial.ts')],
  outfile: TRIAL,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  logLevel: 'warning'
})

const criteria = readJson('decision-criteria.json')
const fixtures = readJson('fixtures/run-history-workloads.json')
const environment = {
  sourceSha: git(['rev-parse', 'HEAD']).stdout.trim(),
  runId: process.env.GITHUB_RUN_ID ?? null,
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  cpu: cpus()[0]?.model ?? 'unknown CPU',
  logicalCpus: cpus().length,
  trials: trialCount
}
const results = { schemaVersion: 1, environment, criteria, fixtures, checks: [], trials: [] }
try {
  await runExperiment()
} catch (error) {
  // Everything measured so far is still saved below.
  results.failure = error instanceof Error ? error.message : String(error)
  console.error(error)
}
if (!results.decisions) {
  process.exitCode = 1
}
saveJson('measurements.json', results)
const summary = renderSummary(results)
writeFileSync(join(options.out, 'summary.md'), summary)
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
}
console.log(summary)
progress(results.decisions ? 'done' : 'stopped without a result')
