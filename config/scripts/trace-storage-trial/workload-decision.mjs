import { FAULTS } from './injected-faults.mjs'
import { median, nearestRank, round } from './trial-decision.mjs'

const CONTROL = '-control'

/** One round's p95 of a workload. An erase happens once in a round. */
function roundP95(trial, workload) {
  return workload === 'erasure'
    ? trial.once.eraseMs
    : nearestRank(
        trial.samples[workload].map((sample) => sample.ms ?? sample),
        0.95
      )
}

const finished = (trials, set, arm) =>
  trials.filter((trial) => trial.set === set && trial.arm === arm && trial.failure === null)

const sharedMeasures = (trial, deliveryBytes) => ({
  openMs: trial.once.openMs,
  reopenMs: trial.once.reopenMs,
  maintenanceMs: trial.once.maintenanceMs,
  retentionMs: trial.once.retentionMs,
  storeRssMiB: Math.max(...Object.values(trial.memory)),
  diskToCorpusRatio: trial.once.diskBytes / deliveryBytes
})

const medianOfEach = (rows) =>
  Object.fromEntries(
    Object.keys(rows[0]).map((name) => [name, round(median(rows.map((row) => row[name])))])
  )

/** How many times slower the first is, where a small difference counts as none. */
const ratioOf = (slower, faster, ignored) =>
  Math.abs(slower - faster) <= ignored ? 1 : slower / faster

function pairedP95(trials, set, workload, arms) {
  const [first, second] = arms.map(
    (arm) =>
      new Map(finished(trials, set, arm).map((trial) => [trial.round, roundP95(trial, workload)]))
  )
  return [...first].flatMap(([index, value]) =>
    second.has(index) ? [[value, second.get(index)]] : []
  )
}

function controlNoise(trials, set, workload, { fallback, noise }) {
  const ratios = pairedP95(trials, set, workload, [fallback, `${fallback}${CONTROL}`]).map(
    ([left, right]) =>
      ratioOf(Math.max(left, right), Math.min(left, right), noise.ignoredDifferenceMs)
  )
  return ratios.length === 0
    ? null
    : { medianRatio: round(median(ratios)), largestRatio: round(Math.max(...ratios)) }
}

function compareWithFallback(trials, set, workload, candidate, rules) {
  const pairs = pairedP95(trials, set, workload, [rules.fallback, candidate])
  const speedups = pairs.map(([own, other]) => ratioOf(own, other, rules.noise.ignoredDifferenceMs))
  return {
    medianSpeedup: round(median(speedups)),
    smallestSpeedup: round(Math.min(...speedups)),
    savingMs: round(median(pairs.map(([own, other]) => own - other)))
  }
}

/** The failures of the comparison itself. One is enough, whichever store or round it came from. */
export function comparisonFailures({ trials, exportedSpans }) {
  const found = trials.flatMap(({ arm, set, round: index, problems }) =>
    Object.entries(problems ?? {}).map(([name, { count, examples }]) => {
      const [{ workload, name: what }] = examples
      return `${name}: ${arm} on ${set} in round ${index + 1}, ${count} times, first ${workload} ${what}`
    })
  )
  const exported = Object.entries(exportedSpans?.problems ?? {}).map(
    ([name, { count, examples }]) =>
      `${name}: Quirky's own export, ${count} times, first ${examples[0].workload} ${examples[0].name}`
  )
  return [...found, ...exported]
}

/** Which injected faults did not turn into a failed comparison of the class they must. */
export const missedFaults = (faults) =>
  Object.entries(FAULTS).flatMap(([name, { reports, at = '' }]) =>
    comparisonFailures({
      trials: [{ arm: 'injected', set: 'observed', round: 0, ...faults[name] }]
    }).some((failure) => failure.startsWith(`${reports}: `) && failure.includes(`first ${at}`))
      ? []
      : [name]
  )

/** The memory that a store took for one workload, next to the part of the round that took the most. */
function memoryNote(own, workload) {
  const parts = medianOfEach(own.map(({ memory }) => memory))
  const [[largest]] = Object.entries(parts).toSorted(([, left], [, right]) => right - left)
  return ` (most in ${largest}, ${parts[workload === 'erasure' ? 'erase' : workload]} in ${workload})`
}

function overShared(trials, corpora, candidate, rules, workload) {
  return rules.decidingSets.flatMap((set) => {
    const own = finished(trials, set, candidate)
    if (own.length === 0) {
      return []
    }
    const medians = medianOfEach(
      own.map((trial) => sharedMeasures(trial, corpora[set].deliveryBytes))
    )
    return Object.entries(medians)
      .filter(
        ([name, value]) =>
          value > rules.sharedBudgets[name] &&
          (name !== 'diskToCorpusRatio' || set === rules.decidingSets.at(-1))
      )
      .map(
        ([name, value]) =>
          `${name} ${value} on ${set}${name === 'storeRssMiB' ? memoryNote(own, workload) : ''}`
      )
  })
}

/** Every question but these is one of the searches, which have names of their own. */
const OTHER_QUESTIONS = { session: 'reconstruction', attempts: 'diff', costs: 'costs' }
const workloadOf = (question) => OTHER_QUESTIONS[question] ?? 'search'

/** What speaks against a store besides its own timings: what it can't answer, and what it costs. */
function objections(workload, candidate, { rules, trials, erasedBytes, exportedSpans, observe }) {
  const reasons = Object.keys(rules.declaredUnsupported[candidate] ?? {})
    .filter(
      (name) =>
        workloadOf(name) === workload &&
        trials.some(
          ({ arm, set, reported }) =>
            arm === candidate && rules.decidingSets.includes(set) && reported?.includes(name)
        )
    )
    .map((name) => `it refuses ${name}`)
  const left = erasedBytes[candidate]?.stages?.afterTheDocumentedReclaim
  if (workload === 'erasure' && left?.files.length !== 0) {
    reasons.push(
      left ? `erased identifiers stay in ${left.files.join(', ')}` : 'erased bytes were not checked'
    )
  }
  if (candidate !== rules.exportedTo) {
    return reasons
  }
  const cannot = exportedSpans?.unsupported.workloads[workload]
  if (cannot) {
    reasons.push(`Quirky's own export can't answer it: ${cannot}`)
  }
  const exporting = observe?.arms.exporting
  if (workload === 'liveWrites' && exporting?.overBudget) {
    reasons.push(
      `exporting to it adds ${exporting.addedMs} ms to a turn, over ${rules.observe.addedTurnMs}`
    )
  }
  return reasons
}

function judgeWorkload(workload, candidate, inputs) {
  const { rules, trials, corpora } = inputs
  const { budgetP95Ms } = rules.workloads[workload]
  const reasons = [
    ...overShared(trials, corpora, candidate, rules, workload),
    ...objections(workload, candidate, inputs)
  ]
  const medians = {}
  let conclusive = true
  for (const set of rules.decidingSets) {
    const own = finished(trials, set, candidate)
    const noise = controlNoise(trials, set, workload, rules)
    if (own.length < rules.schedule.rounds || !noise) {
      reasons.push(`rounds are missing on ${set}`)
      conclusive = false
      continue
    }
    medians[set] = round(median(own.map((trial) => roundP95(trial, workload))))
    if (medians[set] > budgetP95Ms) {
      reasons.push(`p95 ${medians[set]} ms on ${set}, over ${budgetP95Ms}`)
    }
    if (noise.medianRatio > rules.noise.maximumMedianControlRatio) {
      reasons.push(`two identical arms differ ${noise.medianRatio} times on ${set}`)
      conclusive = false
    }
  }
  return { medians, reasons, conclusive }
}

function isEnoughFaster(comparison, noise, { minimumSpeedup, minimumSavingMs }) {
  return (
    comparison.medianSpeedup >= minimumSpeedup &&
    comparison.savingMs >= minimumSavingMs &&
    comparison.smallestSpeedup > noise.largestRatio
  )
}

/** Applies the committed rules to the raw samples. It takes no threshold of its own. */
export function decideWorkloads(inputs) {
  const { rules, trials } = inputs
  const largest = rules.decidingSets.at(-1)
  return Object.fromEntries(
    Object.keys(rules.workloads).map((workload) => {
      const judged = rules.candidates.map((candidate) => {
        const result = judgeWorkload(workload, candidate, inputs)
        if (candidate === rules.fallback) {
          return [candidate, { verdict: 'keep', ...result }]
        }
        if (result.reasons.length > 0) {
          return [candidate, { verdict: 'defer', ...result }]
        }
        const noise = controlNoise(trials, largest, workload, rules)
        const comparison = compareWithFallback(trials, largest, workload, candidate, rules)
        const faster = isEnoughFaster(comparison, noise, rules.replacement)
        const isShown = rules.evidence.liveModelTraces
        return [
          candidate,
          {
            verdict: faster ? (isShown ? 'adopt' : 'defer') : 'restrict',
            ...result,
            comparison,
            reasons: faster
              ? isShown
                ? []
                : ['enough faster, but no trace comes from a real model']
              : ['not enough faster than SQLite']
          }
        ]
      })
      return [workload, Object.fromEntries(judged)]
    })
  )
}

/** The verdicts if nobody asked a store what it declared unsupported. For information only. */
export const decideWithoutDeclared = (inputs) =>
  decideWorkloads({
    ...inputs,
    trials: inputs.trials.map(
      ({ memory: { declaredUnsupported: _part, ...memory }, ...trial }) => ({
        ...trial,
        memory,
        reported: []
      })
    )
  })

/** The stores of each corpus from fast to slow, by the median of their rounds' p95. */
function rankStores({ rules, trials }) {
  const medianP95 = (set, workload, arm) =>
    median(finished(trials, set, arm).map((trial) => roundP95(trial, workload)))
  const rank = (set, workload) =>
    rules.candidates
      .filter((arm) => finished(trials, set, arm).length > 0)
      .map((arm) => ({ arm, p95: round(medianP95(set, workload, arm)) }))
      .toSorted((left, right) => left.p95 - right.p95)
  return Object.fromEntries(
    Object.keys(rules.workloads).map((workload) => [
      workload,
      Object.fromEntries(Object.keys(rules.sets).map((set) => [set, rank(set, workload)]))
    ])
  )
}

/** Pairs of stores that change places between two corpora, beyond what the noise explains. */
export function rankingReversals({ rules, trials }) {
  const { ignoredDifferenceMs } = rules.noise
  const sets = Object.keys(rules.sets)
  const pairsOf = (list) =>
    list.flatMap((left, index) => list.slice(index + 1).map((right) => [left, right]))
  /** The faster of two when it is so in the median and by more than the noise, or null. */
  const fasterOf = (set, workload, [left, right]) => {
    const pairs = pairedP95(trials, set, workload, [left, right])
    if (pairs.length === 0) {
      return null
    }
    const [own, other] = [0, 1].map((side) => median(pairs.map((pair) => pair[side])))
    const noise = controlNoise(trials, set, workload, rules)?.largestRatio ?? 1
    const isClear = ratioOf(Math.max(own, other), Math.min(own, other), ignoredDifferenceMs) > noise
    return isClear ? (own < other ? left : right) : null
  }
  return Object.keys(rules.workloads).flatMap((workload) =>
    pairsOf(rules.candidates).flatMap((pair) =>
      pairsOf(sets).flatMap(([from, to]) => {
        const [before, after] = [from, to].map((set) => fasterOf(set, workload, pair))
        return before && after && before !== after
          ? [{ workload, from, to, fasterBefore: before, fasterAfter: after }]
          : []
      })
    )
  )
}

function summarizeTrials({ rules, trials, corpora }) {
  return Object.fromEntries(
    Object.keys(rules.sets).map((set) => [
      set,
      Object.fromEntries(
        rules.schedule.arms.flatMap((arm) => {
          const own = finished(trials, set, arm)
          return own.length === 0
            ? []
            : [[arm, summarizeArm(own, corpora[set], Object.keys(rules.workloads))]]
        })
      )
    ])
  )
}

function summarizeArm(trials, { deliveryBytes, importedDeliveries, held }, workloads) {
  const pooled = (name) =>
    trials.flatMap(({ samples }) => samples[name].map((sample) => sample.ms ?? sample))
  const importMs = median(
    trials.map(({ samples }) => samples.import.reduce((sum, ms) => sum + ms, 0))
  )
  return {
    rounds: trials.length,
    workloads: Object.fromEntries(
      workloads.map((workload) => {
        const all =
          workload === 'erasure' ? trials.map(({ once }) => once.eraseMs) : pooled(workload)
        return [
          workload,
          {
            samples: all.length,
            p50: nearestRank(all, 0.5),
            p95: nearestRank(all, 0.95),
            medianRoundP95: round(median(trials.map((trial) => roundP95(trial, workload))))
          }
        ]
      })
    ),
    shared: medianOfEach(trials.map((trial) => sharedMeasures(trial, deliveryBytes))),
    importedPerSecond: Math.round(importedDeliveries / (importMs / 1000)),
    closeMs: round(median(trials.map(({ once }) => once.closeMs))),
    cpuSeconds: medianOfEach(trials.map(({ cpu }) => cpu)),
    memoryMiB: medianOfEach(trials.map(({ memory }) => memory)),
    trialRssMiB: round(median(trials.map((trial) => trial.trialRssMiB))),
    diskBytes: median(trials.map(({ once }) => once.diskBytes)),
    held
  }
}

/** Why a run is no evidence. Keeping the fallback isn't such a reason. */
function runFailures(results) {
  const { rules, trials, faults, teardown, erasedBytes, observe, decisive } = results
  const expected =
    rules.schedule.rounds * rules.schedule.arms.length * Object.keys(rules.sets).length
  const complete = trials.filter(({ failure }) => failure === null).length
  return [
    ...comparisonFailures(results),
    ...missedFaults(faults).map((name) => `The injected ${name} did not fail the comparison.`),
    ...(complete < expected ? [`${complete} of ${expected} rounds finished.`] : []),
    ...rules.candidates
      .filter((name) => !erasedBytes[name]?.stages)
      .map((name) => `The erased bytes of ${name} were not checked.`),
    ...(teardown.leftovers > 0 || !teardown.temporaryFolderRemoved
      ? ['The run left a process, port or file behind.']
      : []),
    ...(observe?.failures ?? (decisive ? ['The cost of Observe was not measured.'] : []))
  ]
}

/** Everything that follows from the raw samples and the rules they were taken under. */
export const concludeWorkloads = (results) => ({
  summary: summarizeTrials(results),
  decision: decideWorkloads(results),
  decisionWithoutDeclared: decideWithoutDeclared(results),
  rankings: rankStores(results),
  reversals: rankingReversals(results),
  failures: runFailures(results)
})
