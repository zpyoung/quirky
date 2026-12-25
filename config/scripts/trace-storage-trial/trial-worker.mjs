import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { CANDIDATES } from './candidate-engines.mjs'
import { findErasedBytes } from './erased-bytes.mjs'
import { checkConformance } from './store-conformance.mjs'
import { withFault } from './injected-faults.mjs'
import { openStoredTrajectory } from './stored-trajectory.mjs'
import { createTrialCorpus, digestOf, TRIAL_PATTERNS, TRIAL_SCOPES } from './trial-corpus.mjs'
import { batchesOf, readHistory, referenceFor } from './trial-expectations.mjs'
import { allocatedBytes, processCost, takePeakRss } from './trial-process.mjs'
import { runWorkloads } from './workload-measurement.mjs'

const [mode, inputFile] = process.argv.slice(2)
const input = JSON.parse(readFileSync(inputFile, 'utf8'))

const folderOf = (name) => join(input.folder, name.replaceAll(/[^a-z0-9-]/gi, '_'))

function openEngine(name) {
  const folder = folderOf(name)
  mkdirSync(folder, { recursive: true })
  return CANDIDATES[input.candidate].open({
    ...input.limits,
    folder,
    candidatesFolder: input.candidatesFolder
  })
}

const round = (value) => Math.round(value * 1000) / 1000
const mebibytes = (bytes) => Math.round(bytes / 1024 / 1024)

async function timed(samples, work) {
  const started = performance.now()
  const result = await work()
  samples.push(round(performance.now() - started))
  return result
}

/** User and system time of this process and of the service it runs, if any. */
function cpuSeconds(engine) {
  const { user, system } = process.cpuUsage()
  let service = 0
  if (engine.service) {
    service = processCost(engine.service.processId).cpuSeconds
  }
  return (user + system) / 1e6 + service
}

/** One round for one arm. The answers are checked on every sample, warmup included. */
async function measure() {
  const { batches, expected } = JSON.parse(readFileSync(input.workloadFile, 'utf8'))
  const samples = { accept: [], historyPage: [], match: [] }
  const problems = []
  const ports = []
  const open = async () => {
    const engine = await openEngine('corpus')
    ports.push(...(engine.service ? [engine.service.port] : []))
    return { engine, store: await openStoredTrajectory(engine) }
  }
  const check = (what, actual, digest) => {
    if (digestOf(actual) !== digest) {
      problems.push(what)
    }
  }

  const prepare = []
  let { engine, store } = await timed(prepare, open)
  const cpuAtStart = cpuSeconds(engine)
  const statuses = []
  for (const batch of batches) {
    const receipts = await timed(samples.accept, () => store.accept(batch))
    statuses.push(...receipts.map(({ status }) => status))
  }
  check('receipts', statuses, expected.statuses)
  const cpuAfterAccept = cpuSeconds(engine)

  const { warmupPasses, measuredPasses } = input
  for (let pass = 0; pass < warmupPasses + measuredPasses; pass += 1) {
    const into = pass < warmupPasses ? [] : samples.match
    for (const [index, scope] of TRIAL_SCOPES.entries()) {
      const reader = store.reader(scope)
      for (const [name, pattern] of Object.entries(TRIAL_PATTERNS)) {
        check(
          `match ${name}`,
          await timed(into, () => reader.match(pattern)),
          expected.matches[index][name]
        )
      }
    }
  }
  const cpuAfterMatch = cpuSeconds(engine)

  for (const into of [[], samples.historyPage]) {
    for (const [index, scope] of TRIAL_SCOPES.entries()) {
      const reader = store.reader(scope)
      const paged = { read: (query) => timed(into, () => reader.read(query)) }
      const { events } = await readHistory(paged, scope)
      check(
        'history',
        events.map(({ id, revision }) => [id, revision]),
        expected.histories[index]
      )
    }
  }

  await store.close()
  const diskBytes = allocatedBytes(folderOf('corpus'))
  const reopen = []
  ;({ engine, store } = await timed(reopen, async () => {
    const reopened = await open()
    await reopened.store.reader(TRIAL_SCOPES[0]).match(TRIAL_PATTERNS.exactCall)
    return reopened
  }))
  const { held } = await store.coverage()
  const erase = []
  await timed(erase, () => store.erase(TRIAL_SCOPES[2]))
  const { held: heldAfterErase } = await store.coverage()
  if (heldAfterErase !== expected.heldAfterErase) {
    problems.push('erase')
  }
  await store.close()
  return {
    samples,
    ports,
    problems: [...new Set(problems)],
    droppedEvents: expected.held - held,
    prepareMs: prepare[0],
    reopenMs: reopen[0],
    eraseScopeMs: erase[0],
    acceptCpuSeconds: round(cpuAfterAccept - cpuAtStart),
    matchCpuSeconds: round(cpuAfterMatch - cpuAfterAccept),
    diskBytes
  }
}

async function conformance() {
  const { deliveries } = createTrialCorpus()
  const reference = await referenceFor(deliveries)
  return checkConformance({ openEngine, folderOf, deliveries, reference })
}

/** Prints the number of acknowledged batches until something kills it. */
async function acceptUntilKilled() {
  const store = await openStoredTrajectory(await openEngine('killed'))
  for (const [index, batch] of batchesOf(createTrialCorpus().deliveries).entries()) {
    await store.accept(batch)
    process.stdout.write(`${index + 1}\n`)
  }
  throw new Error('Nothing killed this process')
}

async function verifyAfterKill() {
  const acknowledged = batchesOf(createTrialCorpus().deliveries).slice(0, input.acknowledgedBatches)
  const reference = await referenceFor(acknowledged.flat())
  const store = await openStoredTrajectory(await openEngine('killed'))
  let lost = 0
  let expected = 0
  for (const { scope, events } of reference.answers) {
    const history = await readHistory(store.reader(scope), scope)
    const held = new Map(history.events.map(({ id, revision }) => [id, revision]))
    expected += events.length
    lost += events.filter(({ id, revision }) => !(held.get(id) >= revision)).length
  }
  await store.close()
  return { acknowledgedBatches: input.acknowledgedBatches, expected, lost }
}

/** Opens the same store each time. `fault` breaks it on purpose. */
function openCorpusStore() {
  const ports = []
  return {
    ports,
    async open() {
      const engine = await openEngine('corpus')
      ports.push(...(engine.service ? [engine.service.port] : []))
      return withFault(engine, input.fault)
    },
    set: JSON.parse(readFileSync(input.setFile, 'utf8')),
    diskBytes: () => allocatedBytes(folderOf('corpus'))
  }
}

/**
 * Tells the store's memory from the trial's own. A store inside this process can't be told apart, so
 * it is charged with all that the process grew, which can only count against it.
 */
function memoryMeter() {
  takePeakRss(process.pid)
  const atStart = process.memoryUsage.rss()
  return ({ service }) => {
    const own = takePeakRss(process.pid)
    const store = service ? takePeakRss(service.processId) : Math.max(own - atStart, 0)
    return { storeMiB: mebibytes(store), trialMiB: mebibytes(service ? own : atStart) }
  }
}

/** One round of the six workloads for one arm. */
async function workloads() {
  const { ports, open, set, diskBytes } = openCorpusStore()
  const measured = await runWorkloads({
    open,
    set,
    schedule: input.schedule,
    unsupported: input.unsupported,
    instruments: { cpuSeconds, diskBytes, takeMemory: memoryMeter() }
  })
  return { ...measured, ports }
}

async function erasedBytes() {
  const { ports, ...corpus } = openCorpusStore()
  return { ...(await findErasedBytes({ ...corpus, folder: folderOf('corpus') })), ports }
}

const modes = {
  measure,
  workloads,
  erasedBytes,
  conformance,
  acceptUntilKilled,
  verifyAfterKill
}
writeFileSync(input.resultFile, JSON.stringify(await modes[mode]()))
