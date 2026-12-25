import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { loadavg, tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { eventually, loadHost } from '../pi-bolt-probe/harness-bridge-host.mjs'
import { personOf, startObserve } from '../pi-bolt-probe/observed-chat.mjs'
import { readVersions } from '../pi-bolt-probe/probe-run.mjs'
import {
  startHostTrajectdb,
  connectToTrajectdb
} from '../pi-bolt-probe/trajectdb-behind-faults.mjs'
import { compareExportedSpans } from './exported-span-check.mjs'
import { candidateEntry } from './install-candidates.mjs'
import { observedAgent, runChat } from './observed-traces/observed-chat-capture.mjs'
import { chatsOf } from './observed-traces/observed-chat-scripts.mjs'
import { judgeObserve } from './observe-cost-decision.mjs'
import { round } from './trial-decision.mjs'
import { describeEnvironment } from './trial-environment.mjs'
import { filesHolding } from './store-conformance.mjs'
import { allocatedBytes, processCost } from './trial-process.mjs'
import { armsInRound } from './trial-schedule.mjs'

const rulesFile = path.join(import.meta.dirname, 'workload-rules.json')
const STORE = 'trajectdb'
/** Every arm runs this chat, so they differ only in what happens to its trace. */
const CHAT = { seed: 4700 }
const CHAT_SHAPE = {
  tasks: [],
  long: [{ name: 'long', turns: 12, stepsPerTurn: 6, forksAfter: [5] }]
}
const USAGE =
  'Usage: measure-observe-cost.mjs --pi-bolt <program> --candidates <folder> [--rounds <n>] <result file>'

const timed = async (work) => {
  const started = performance.now()
  const value = await work()
  return { value, ms: round(performance.now() - started) }
}

/** One arm's Observe, started as a host starts it, and how to take it down again. */
async function openArm(arm, { host, program, folder }) {
  const observe = path.join(folder, 'observe')
  mkdirSync(observe, { recursive: true })
  if (arm !== 'exporting') {
    const service = await startObserve(host, observe)
    return { service, observe, stop: async () => service.stop() }
  }
  const storeFolder = path.join(folder, 'trajectory-store')
  const { value: database, ms: startupMs } = await timed(() =>
    startHostTrajectdb(host, program, storeFolder)
  )
  const owner = host.createTrajectoryStoreOwner(storeFolder)
  const service = await startObserve(host, observe, {
    stores: [host.trajectdbTraceExport(() => owner)]
  })
  await connectToTrajectdb(owner, database)
  return {
    service,
    observe,
    database,
    storeFolder,
    startupMs,
    async stop() {
      service.stop()
      await service.settled()
      await owner.close()
      await database.down()
    }
  }
}

async function runArm(arm, { host, command, program, root, chat, isExamined }) {
  const folder = mkdtempSync(path.join(root, `${arm}-`))
  const opened = await openArm(arm, { host, program, folder })
  const { service, database } = opened
  const agent = observedAgent(host)
  const person = personOf(service, agent)
  let isRunning = true
  try {
    const collects = arm === 'local-only' || arm === 'exporting'
    const granted = collects
      ? await person.enable({ exportTo: arm === 'exporting' ? [STORE] : [] })
      : null
    const storeBefore = database ? processCost(database.processId()) : null
    const cpuBefore = process.cpuUsage()
    const { value: stepMs, ms: chatMs } = await timed(() =>
      runChat(host, () => service, { command, workspaceKind: 'folder', chat, index: 0 })
    )
    const { value: delivered, ms: deliveryLagMs } = await timed(() =>
      database ? settleExport(person, service) : null
    )
    const { user, system } = process.cpuUsage(cpuBefore)
    const measured = {
      turnMs: stepMs.filter((_, index) => chat.acts[index].send).map(round),
      chatMs,
      hostCpuSeconds: round((user + system) / 1e6),
      observeBytes: allocatedBytes(opened.observe)
    }
    if (!collects) {
      assert.equal(await person.status(), null)
      return measured
    }
    const [{ id: collection }] = granted.collections
    const { stored, lost } = await person.status()
    const result = { ...measured, events: stored.events, lost, deliveryLagMs }
    if (database) {
      const cost = processCost(database.processId())
      Object.assign(result, {
        startupMs: opened.startupMs,
        exported: delivered,
        storeCpuSeconds: round(cost.cpuSeconds - storeBefore.cpuSeconds),
        storePeakRssMiB: Math.round(cost.peakRssBytes / 1024 / 1024),
        storeBytes: allocatedBytes(opened.storeFolder)
      })
      if (isExamined) {
        const events = await person.events(collection)
        result.exportedSpans = await compareExportedSpans({ database, collection, events })
      }
    }
    const texts = isExamined ? await erasedTexts(person, collection) : []
    const { ms: eraseMs } = await timed(async () => {
      await person.erase(1000)
      await eventually(
        'the erase to be confirmed',
        async () => (await person.status()).deletions[0].status === 'complete'
      )
    })
    const erasedBytes = isExamined
      ? { afterQuirkyConfirmedTheErase: filesHolding(folder, texts) }
      : null
    isRunning = false
    const { ms: teardownMs } = await timed(opened.stop)
    if (isExamined && database) {
      // Quirky's own key may not do this, so the throwaway store gets another for it.
      const adminKey = randomBytes(24).toString('hex')
      appendFileSync(host.apiKeyFile(database.dataFolder), `admin:${adminKey}\n`)
      await database.up()
      erasedBytes.afterARestart = filesHolding(folder, texts)
      await database.query('optimize table spans final', adminKey)
      await database.query('vacuum', adminKey)
      await database.down()
      erasedBytes.afterAnAdministratorReclaims = filesHolding(folder, texts)
      rmSync(opened.storeFolder, { recursive: true })
      erasedBytes.afterDeletingTheDataFolder = filesHolding(folder, texts)
    }
    return {
      ...result,
      eraseMs,
      teardownMs,
      ...(erasedBytes ? { erasedBytes } : {})
    }
  } finally {
    if (isRunning) {
      await opened.stop()
    }
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}

/** The trace's own fingerprints. Its collection stays named in the record of the deletion. */
async function erasedTexts(person, collection) {
  const events = await person.events(collection)
  return [
    ...new Set(events.flatMap(({ id, scope }) => [id, scope.session, scope.run, scope.attempt]))
  ]
}

/** Waits until TrajectDB has everything that Observe kept. */
async function settleExport(person, service) {
  const own = async () => (await person.status()).exports.find(({ store }) => store === STORE)
  await eventually('the export to finish', async () => (await own()).waiting === 0)
  await service.settled()
  return own()
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'pi-bolt': { type: 'string' },
      candidates: { type: 'string' },
      rounds: { type: 'string' }
    }
  })
  const [resultFile] = positionals
  if (!resultFile || !values['pi-bolt'] || !values.candidates) {
    throw new Error(USAGE)
  }
  const committed = JSON.parse(readFileSync(rulesFile, 'utf8')).observe
  const rules = { ...committed, rounds: Number(values.rounds ?? committed.rounds) }
  const command = path.resolve(values['pi-bolt'])
  const program = candidateEntry(STORE, path.resolve(values.candidates))
  const { piBoltVersion } = await readVersions(command)
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'observe-cost-')))
  const runs = []
  const [chat] = chatsOf(CHAT, CHAT_SHAPE, {}, 0)
  try {
    const host = await loadHost(root)
    for (let index = -rules.warmupRounds; index < rules.rounds; index += 1) {
      for (const arm of armsInRound(rules.arms, index + rules.warmupRounds)) {
        const [loadBefore] = loadavg()
        const run = await runArm(arm.replace(/-control$/, ''), {
          host,
          command,
          program,
          root,
          chat,
          isExamined: index === 0
        })
        if (index >= 0) {
          runs.push({ arm, round: index, loadBefore, ...run })
        }
      }
      console.error(`measured round ${index + 1} of ${rules.rounds}`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  }
  const { exportedSpans } = runs.find((run) => run.exportedSpans)
  const { arms, failures } = judgeObserve(runs, rules)
  const cleanup = existsSync(root) ? ['A temporary folder stayed behind.'] : []
  const result = {
    version: 1,
    environment: describeEnvironment(rulesFile),
    piBoltVersion,
    chat: { turns: chat.acts.filter(({ send }) => send).length, planted: chat.planted },
    rules,
    arms,
    failures: [...failures, ...cleanup],
    exportedSpans,
    runs: runs.map(({ exportedSpans: _asked, ...run }) => run)
  }
  mkdirSync(path.dirname(path.resolve(resultFile)), { recursive: true })
  writeFileSync(resultFile, `${JSON.stringify(result)}\n`)
  console.log(JSON.stringify({ arms, failures: result.failures, exported: exportedSpans.problems }))
}

await main()
