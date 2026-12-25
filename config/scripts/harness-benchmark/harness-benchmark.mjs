import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { prepareArm } from './arm-preparation.mjs'
import { NO_COST } from './arms/harness-arm.mjs'
import { prepareScoring } from './check-process.mjs'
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
import { confinementKind, repositoryFolders } from './worker-confinement.mjs'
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
const notRun = (status, reason) => ({ status, reason, ...NOT_RUN })
/** Holds an attempt's place until it ends, so that an interrupted run keeps its denominators. */
const notReached = ({ arm }) =>
  arm.unavailable ? notRun('unavailable', arm.unavailable) : notRun('canceled', 'runner-stopped')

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

function toRecord({ runId, attempt, outcome }) {
  const { task, arm, repetition, budget } = attempt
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
 * @param {(record: object, runRecords: object) => void | Promise<void>} [options.onAttempt]
 *   Gets each finished record and a valid export of the run so far. Save that one, because an error
 *   ends the run without a result.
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
    const repository = await repositoryFolders()
    const hidden = [...repository, root]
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
    const planned = planAttempts({ ...corpus, arms: prepared, repetitions, seed }).map(
      (attempt) => {
        const script = { taskId: attempt.task.taskId, repetition: attempt.repetition }
        const { budget } = attempt.task
        return { ...attempt, budget: attempt.arm.adapter?.budgetFor?.(budget, script) ?? budget }
      }
    )
    const run = {
      runId,
      seed,
      repetitions,
      live,
      maxCostMicros: maxCostUsd === null ? null : toMicros(maxCostUsd)
    }
    const exportOf = (records) => checkedExport({ corpus, run, arms: prepared, records })
    let records = planned.map((attempt) =>
      toRecord({ runId, attempt, outcome: notReached(attempt) })
    )
    // Before anything is spent, because the contract refuses some names and equal arms
    let runRecords = exportOf(records)
    const canRun = prepared.some(({ unavailable }) => unavailable === null)
    const snapshots = await prepareSnapshots(canRun ? corpus.tasks : [], {
      root: path.join(root, 'snapshots'),
      cacheFolder: cacheFolder ?? path.join(root, 'source.git')
    })
    const scoring = await prepareScoring({ root, confinement, hidden: repository })
    const runner = { snapshots, scoring, hidden, confinement }
    const ledger = openCostLedger(maxCostUsd ?? 0)
    for (const [index, attempt] of planned.entries()) {
      const { task, arm, repetition, budget } = attempt
      const isLive = arm.exported.configuration.evidence === 'live'
      let outcome
      if (arm.unavailable) {
        outcome = notRun('unavailable', arm.unavailable)
      } else if (signal.aborted) {
        outcome = notRun('canceled', 'operator-canceled')
      } else if (isLive && !ledger.canAfford(budget.maxCostUsd)) {
        outcome = notRun('canceled', 'cost-ceiling')
      } else {
        outcome = await runAttempt({ task, prepared: arm, repetition, budget, runner, signal })
        if (isLive) {
          ledger.settle(outcome.cost, budget.maxCostUsd)
        }
      }
      const record = toRecord({ runId, attempt, outcome })
      records = records.with(index, record)
      runRecords = exportOf(records)
      await onAttempt(record, runRecords)
    }
    return runRecords
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

const PROBLEMS_SHOWN = 5

function checkedExport({ corpus, run, arms, records }) {
  const { corpusId, corpusVersion, corpusDigest, tasks } = corpus
  const reading = readRunRecordsExport({
    contract: RUN_RECORDS_CONTRACT,
    version: RUN_RECORDS_CONTRACT_VERSION,
    corpus: { corpusId, corpusVersion, corpusDigest, tasks: tasks.map(exportTask) },
    run,
    arms: arms.map(({ exported }) => exported),
    records
  })
  if (!reading.ok) {
    const problems = reading.problems.slice(0, PROBLEMS_SHOWN).join('\n')
    throw new Error(`This run cannot be recorded:\n${problems}`)
  }
  return reading.export
}
