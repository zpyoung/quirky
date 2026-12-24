import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { prepareArm } from './arm-preparation.mjs'
import { NO_COST } from './arms/harness-arm.mjs'
import { runAttempt } from './harness-attempt.mjs'
import {
  RUN_RECORDS_CONTRACT,
  RUN_RECORDS_CONTRACT_VERSION,
  digestOf,
  readRunRecordsExport,
  recordDigestFor,
  recordIdFor
} from './run-records-v1.ts'
import { exportBudget, exportTask, loadCorpus, toMicros } from './task-corpus.mjs'
import { prepareSnapshots } from './task-snapshot.mjs'
import { confinementKind, foldersToHide } from './worker-confinement.mjs'
import { workerEnvironment } from './worker-environment.mjs'

const NOT_RUN = {
  firstPass: null,
  final: null,
  interventions: { followUps: 0, humanRequests: 0 },
  modelsServed: [],
  usage: null,
  cost: NO_COST,
  observation: { startedAt: null, elapsedMs: null }
}

/** Every planned attempt in an order that the seed fixes, so that no arm always runs first. */
export function planAttempts({ tasks, arms, repetitions, seed }) {
  return Array.from({ length: repetitions }, (_, index) => index + 1)
    .flatMap((repetition) =>
      tasks.flatMap((task) => arms.map((arm) => ({ repetition, task, arm })))
    )
    .map((attempt) => ({
      ...attempt,
      order: digestOf([seed, attempt.repetition, attempt.task.taskId, attempt.arm.exported.armId])
    }))
    .toSorted(
      (left, right) => left.repetition - right.repetition || (left.order < right.order ? -1 : 1)
    )
}

/** Holds live spending under a ceiling by setting an attempt's whole budget aside beforehand. */
export function openCostLedger(maxCostUsd) {
  let spentUsd = 0
  return {
    canAfford: (budgetUsd) => spentUsd + budgetUsd <= maxCostUsd,
    settle({ micros, quality }, budgetUsd) {
      const known = Number(micros ?? 0) / 1_000_000
      const isWhole = quality === 'reported' || quality === 'estimated'
      spentUsd += isWhole ? known : Math.max(known, budgetUsd)
    }
  }
}

const SERVED_NAME = /^[A-Za-z0-9][A-Za-z0-9:._/@[\]-]{0,199}$/

/** A provider picks these names, so one that does not fit the contract is not copied into it. */
const safeModelNames = (names) =>
  [...new Set(names.map((name) => (SERVED_NAME.test(name) ? name : 'unrecognized')))].toSorted()

function toRecord({ runId, attempt, budget, outcome }) {
  const { task, arm, repetition } = attempt
  const { armId, configurationDigest } = arm.exported
  const identity = {
    configurationDigest,
    taskId: task.taskId,
    snapshotDigest: task.snapshotDigest,
    repetition
  }
  const record = {
    recordId: recordIdFor(runId, identity),
    armId,
    ...identity,
    ...outcome,
    modelsServed: safeModelNames(outcome.modelsServed),
    effectiveBudget: exportBudget(budget)
  }
  return { ...record, recordDigest: recordDigestFor(record) }
}

/**
 * Runs every planned attempt, one after another so that their times compare, and returns a
 * validated export.
 *
 * @param {object} options
 * @param {object[]} options.arms From `parseArm`.
 * @param {number | null} options.maxCostUsd Required when `live` is true.
 */
export async function runHarnessBenchmark({
  arms,
  runId,
  seed,
  repetitions,
  live = false,
  maxCostUsd = null,
  binaries = {},
  signInFolders = {},
  prices = {},
  taskIds,
  cacheFolder,
  signal = new AbortController().signal,
  onAttempt = () => {}
}) {
  if (live && !(maxCostUsd > 0)) {
    throw new Error('A live run needs a cost ceiling')
  }
  const corpus = loadCorpus({ taskIds })
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'harness-runner-')))
  try {
    const scoringRoot = path.join(root, 'scoring')
    await mkdir(scoringRoot)
    const hidden = await foldersToHide(root)
    const confinement = confinementKind()
    const options = {
      live,
      binaries,
      signInFolders,
      prices,
      confinement,
      environment: workerEnvironment({ hidden }),
      tools: [...new Set(corpus.tasks.flatMap(({ allowedTools }) => allowedTools))]
    }
    const prepared = await Promise.all(arms.map((arm) => prepareArm(arm, options)))
    const canRun = prepared.some(({ unavailable }) => unavailable === null)
    const snapshots = await prepareSnapshots(canRun ? corpus.tasks : [], {
      root: path.join(root, 'snapshots'),
      cacheFolder: cacheFolder ?? path.join(root, 'source.git')
    })
    const runner = { snapshots, scoringRoot, hidden, confinement }
    const ledger = openCostLedger(maxCostUsd ?? 0)
    const records = []
    for (const attempt of planAttempts({ ...corpus, arms: prepared, repetitions, seed })) {
      const { task, arm, repetition } = attempt
      const isLive = arm.exported.configuration.evidence === 'live'
      const script = { taskId: task.taskId, repetition }
      const budget = arm.adapter?.budgetFor?.(task.budget, script) ?? task.budget
      let outcome
      if (arm.unavailable) {
        outcome = { status: 'unavailable', reason: arm.unavailable, ...NOT_RUN }
      } else if (signal.aborted) {
        outcome = { status: 'canceled', reason: 'operator-canceled', ...NOT_RUN }
      } else if (isLive && !ledger.canAfford(budget.maxCostUsd)) {
        outcome = { status: 'canceled', reason: 'cost-ceiling', ...NOT_RUN }
      } else {
        outcome = await runAttempt({ task, prepared: arm, repetition, budget, runner, signal })
        if (isLive) {
          ledger.settle(outcome.cost, budget.maxCostUsd)
        }
      }
      const record = toRecord({ runId, attempt, budget, outcome })
      records.push(record)
      onAttempt(record)
    }
    return checkedExport({
      contract: RUN_RECORDS_CONTRACT,
      version: RUN_RECORDS_CONTRACT_VERSION,
      corpus: {
        corpusId: corpus.corpusId,
        corpusVersion: corpus.corpusVersion,
        corpusDigest: corpus.corpusDigest,
        tasks: corpus.tasks.map(exportTask)
      },
      run: {
        runId,
        seed,
        repetitions,
        live,
        maxCostMicros: maxCostUsd === null ? null : toMicros(maxCostUsd)
      },
      arms: prepared.map(({ exported }) => exported),
      records
    })
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

function checkedExport(value) {
  const reading = readRunRecordsExport(value)
  if (!reading.ok) {
    throw new Error(`The run produced an invalid export:\n${reading.problems.join('\n')}`)
  }
  return reading.export
}
