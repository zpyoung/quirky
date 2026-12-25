import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, release, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { CANDIDATES } from './candidate-engines.mjs'
import { readInstalledCandidate } from './install-candidates.mjs'
import { renderTrialReport } from './trial-report.mjs'
import { createTrialCorpus, digestOf, TRIAL_SCOPES } from './trial-corpus.mjs'
import { candidateOf, decideTrial, trialFailures } from './trial-decision.mjs'
import { batchesOf, referenceFor } from './trial-expectations.mjs'
import { acceptsConnections, runTrialProcess } from './trial-process.mjs'

const here = import.meta.dirname
const repository = resolve(here, '../../..')
const rulesFile = join(here, 'decision-rules.json')
const rules = JSON.parse(readFileSync(rulesFile, 'utf8'))
const worker = join(here, 'trial-worker.mjs')
// A balanced Latin square for four arms.
const ORDERS = [
  [0, 1, 3, 2],
  [1, 2, 0, 3],
  [2, 3, 1, 0],
  [3, 0, 2, 1]
]
const KILL_AFTER_BATCHES = 20

const git = (...args) =>
  execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8' }).trim()

/** Product files that could start a trace. An empty list means that there is nothing to disable. */
function productTraceImporters() {
  const { status, stdout, stderr } = spawnSync(
    'git',
    [
      '-C',
      repository,
      'grep',
      '--untracked',
      '-lE',
      'plugin-sdk/trajectory|(createMemory|project)Trajectory|readTrajectoryEvent',
      '--',
      'src',
      'mobile',
      'plugins',
      ':!src/packages/plugin-sdk',
      ':!*.test.*'
    ],
    { encoding: 'utf8' }
  )
  // Git answers 1 when nothing matches.
  if (status !== 0 && status !== 1) {
    throw new Error(stderr)
  }
  return stdout.split('\n').filter(Boolean)
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { 'require-candidates': { type: 'boolean', default: false } }
  })
  const [candidatesFolder, outputFolder] = positionals.map((path) => resolve(path))
  if (!candidatesFolder || !outputFolder) {
    throw new Error(
      'Usage: node run-trace-storage-trial.mjs [--require-candidates] <candidates folder> <output folder>'
    )
  }
  mkdirSync(outputFolder, { recursive: true })
  const root = mkdtempSync(join(tmpdir(), 'trace-storage-trial-'))
  process.once('exit', () => rmSync(root, { recursive: true, force: true }))
  const started = Date.now()
  const run = await runTrial({ root, candidatesFolder })
  rmSync(root, { recursive: true, force: true })
  const results = { ...run, seconds: Math.round((Date.now() - started) / 1000) }
  results.teardown.temporaryFolderRemoved = !existsSync(root)
  writeFileSync(join(outputFolder, 'trial-results.json'), `${JSON.stringify(results)}\n`)
  writeFileSync(join(outputFolder, 'trial-report.md'), renderTrialReport(results, rules))
  const { outcome, adapter, reason } = results.decision
  console.log(JSON.stringify({ outcome, adapter, reason, teardown: results.teardown }))
  const failures = trialFailures(results, rules, values['require-candidates'])
  if (failures.length > 0) {
    console.error(failures.join('\n'))
    process.exitCode = 1
  }
}

async function runTrial({ root, candidatesFolder }) {
  const corpus = createTrialCorpus()
  const corpusBytes = Buffer.byteLength(
    corpus.deliveries.map((value) => JSON.stringify(value)).join('\n')
  )
  const reference = await referenceFor(corpus.deliveries)
  const held = reference.coverage.held
  const workloadFile = join(root, 'workload.json')
  writeFileSync(
    workloadFile,
    JSON.stringify({
      batches: batchesOf(corpus.deliveries),
      expected: {
        held,
        heldAfterErase: held - reference.answers[2].events.length,
        statuses: digestOf(reference.receipts.map(({ status }) => status)),
        histories: reference.answers.map(({ events }) =>
          digestOf(events.map(({ id, revision }) => [id, revision]))
        ),
        matches: reference.answers.map(({ matches }) =>
          Object.fromEntries(
            Object.entries(matches).map(([name, value]) => [name, digestOf(value)])
          )
        )
      }
    })
  )

  let processes = 0
  let ports = 0
  let leftovers = 0
  async function runWorker(mode, candidate, { folder, keep = false, onOutput, ...input } = {}) {
    processes += 1
    const home = folder ?? mkdtempSync(join(root, `${mode}-`))
    const inputFile = join(root, `input-${processes}.json`)
    const resultFile = join(root, `result-${processes}.json`)
    writeFileSync(
      inputFile,
      JSON.stringify({
        ...input,
        candidate,
        candidatesFolder,
        folder: home,
        resultFile,
        limits: rules.limits
      })
    )
    const { leftProcesses, ...outcome } = await runTrialProcess({
      script: worker,
      args: [mode, inputFile],
      home,
      limits: rules.limits,
      onOutput
    })
    const result = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, 'utf8')) : {}
    const { ports: opened = [], ...measured } = result
    ports += opened.length
    const stillOpen = (await Promise.all(opened.map(acceptsConnections))).filter(Boolean).length
    if (!keep) {
      rmSync(home, { recursive: true, force: true })
    }
    const leftover = leftProcesses > 0 || stillOpen > 0 || (!keep && existsSync(home))
    leftovers += leftover ? 1 : 0
    return { ...measured, ...outcome, leftover }
  }

  async function checkAcknowledged(candidate) {
    let acknowledgedBatches = 0
    const home = mkdtempSync(join(root, 'killed-'))
    const killed = await runWorker('acceptUntilKilled', candidate, {
      folder: home,
      keep: true,
      onOutput(chunk, kill) {
        acknowledgedBatches = Math.max(acknowledgedBatches, ...chunk.trim().split('\n').map(Number))
        if (acknowledgedBatches >= KILL_AFTER_BATCHES) {
          kill()
        }
      }
    })
    const verified = await runWorker('verifyAfterKill', candidate, {
      folder: home,
      acknowledgedBatches
    })
    const passed =
      killed.failure === 'killed_by_SIGKILL' && verified.failure === null && verified.lost === 0
    return {
      gate: {
        passed,
        problems: passed ? [] : [{ killed: killed.failure, reopened: verified.failure }]
      },
      afterKill: { acknowledgedBatches, expected: verified.expected, lost: verified.lost },
      leftover: killed.leftover || verified.leftover
    }
  }

  const conformance = {}
  for (const name of rules.simplestFirst) {
    const installed = CANDIDATES[name].download
      ? readInstalledCandidate(name, candidatesFolder)
      : { available: true }
    if (!installed.available) {
      conformance[name] = installed
      continue
    }
    const checked = await runWorker('conformance', name)
    if (checked.failure) {
      conformance[name] = { ...installed, failure: checked.failure }
      continue
    }
    const { gate, afterKill, leftover } = await checkAcknowledged(name)
    const clean = !checked.leftover && !leftover
    conformance[name] = {
      ...installed,
      engineVersion: checked.version,
      gates: {
        ...checked.gates,
        acknowledged: gate,
        teardown: { passed: clean, problems: clean ? [] : [{ left: 'a process, port or file' }] }
      },
      afterKill,
      operations: checked.operations,
      unimplemented: CANDIDATES[name].unimplemented
    }
    console.error(`checked ${name}`)
  }

  const { arms, rounds, warmupPasses, measuredPasses } = rules.schedule
  const measurable = arms.filter((arm) => conformance[candidateOf(arm)].gates)
  const trials = []
  for (let round = 0; round < rounds; round += 1) {
    for (const arm of ORDERS[round % ORDERS.length].map((index) => arms[index])) {
      if (measurable.includes(arm)) {
        const [loadBefore] = loadavg()
        const trial = await runWorker('measure', candidateOf(arm), {
          workloadFile,
          warmupPasses,
          measuredPasses
        })
        trials.push({ arm, round, loadBefore, ...trial })
      }
    }
    console.error(`measured round ${round + 1} of ${rounds}`)
  }

  const inputs = { rules, conformance, trials, corpusBytes }
  return {
    version: 1,
    environment: {
      commit: git('rev-parse', 'HEAD'),
      uncommittedTrialFiles: git('status', '--porcelain', '--', here) !== '',
      rulesSha256: createHash('sha256').update(readFileSync(rulesFile)).digest('hex'),
      node: process.version,
      processor: cpus()[0].model,
      processors: cpus().length,
      kernel: release(),
      runner: process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'local'
    },
    product: { started: false, traceImporters: productTraceImporters() },
    corpus: {
      sha256: digestOf(corpus.deliveries),
      deliveries: corpus.deliveries.length,
      events: held,
      bytes: corpusBytes,
      scopes: TRIAL_SCOPES.length,
      missingRanges: reference.coverage.missing.length
    },
    conformance,
    trials,
    teardown: { processes, ports, leftovers },
    decision: decideTrial(inputs),
    withoutErasedTextGate: summarizeDecision(decideTrial({ ...inputs, ignoredGate: 'erasedText' }))
  }
}

/** A sensitivity check, never the decision: one gate concerns the adapter's own query text. */
const summarizeDecision = ({ outcome, adapter, reason, comparisons, candidates }) => ({
  outcome,
  adapter,
  reason,
  comparisons,
  candidates: Object.fromEntries(
    Object.entries(candidates).map(([name, { summary: _summary, ...judged }]) => [name, judged])
  )
})

await main()
