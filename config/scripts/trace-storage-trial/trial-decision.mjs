/** The control arm is SQLite again, so the difference between the two is the noise. */
export const candidateOf = (arm) => arm.replace(/-control$/, '')

export const nearestRank = (samples, share) => {
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted[Math.max(Math.ceil(share * sorted.length) - 1, 0)]
}
export const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = sorted.length / 2
  return Number.isInteger(middle)
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[Math.floor(middle)]
}
export const round = (value) => Math.round(value * 1000) / 1000

/** One round's value of every measure the rules set a budget for, from its raw samples. */
function measuresOf(trial, corpusBytes) {
  return {
    matchP95Ms: nearestRank(trial.samples.match, 0.95),
    historyPageP95Ms: nearestRank(trial.samples.historyPage, 0.95),
    acceptBatchP95Ms: nearestRank(trial.samples.accept, 0.95),
    eraseScopeMs: trial.eraseScopeMs,
    reopenMs: trial.reopenMs,
    peakTreeRssMiB: trial.peakTreeRssMiB,
    diskToCorpusRatio: trial.diskBytes / corpusBytes
  }
}

function summarizeArm(trials, corpusBytes) {
  const rounds = trials.map((trial) => measuresOf(trial, corpusBytes))
  const medianOf = (read) => round(median(trials.map(read)))
  const latency = (name) => {
    const pooled = trials.flatMap(({ samples }) => samples[name])
    return {
      samples: pooled.length,
      p50: nearestRank(pooled, 0.5),
      p95: nearestRank(pooled, 0.95),
      p99: nearestRank(pooled, 0.99)
    }
  }
  return {
    rounds: rounds.length,
    medians: Object.fromEntries(
      Object.keys(rounds[0]).map((name) => [name, round(median(rounds.map((row) => row[name])))])
    ),
    matchP95MsByRound: rounds.map(({ matchP95Ms }) => matchP95Ms),
    latencyMs: {
      accept: latency('accept'),
      match: latency('match'),
      historyPage: latency('historyPage')
    },
    prepareMs: medianOf(({ prepareMs }) => prepareMs),
    acceptCpuSeconds: medianOf(({ acceptCpuSeconds }) => acceptCpuSeconds),
    matchCpuSeconds: medianOf(({ matchCpuSeconds }) => matchCpuSeconds),
    diskBytes: medianOf(({ diskBytes }) => diskBytes),
    droppedEvents: trials.reduce((total, { droppedEvents }) => total + droppedEvents, 0)
  }
}

/** A gate can fail in the conformance run or in any round, also a control or unfinished one. */
function failedGatesOf(conformance, trials) {
  const failed = Object.entries(conformance.gates)
    .filter(([, { passed }]) => !passed)
    .map(([name]) => name)
  for (const { problems = [], droppedEvents = 0, leftover } of trials) {
    failed.push(...problems.map((problem) => `${problem.split(' ')[0]} (measured round)`))
    failed.push(...(droppedEvents === 0 ? [] : ['acknowledged (measured round)']))
    failed.push(...(leftover ? ['teardown (measured round)'] : []))
  }
  return [...new Set(failed)]
}

function judgeCandidate(name, { rules, conformance, trials, corpusBytes, ignoredGate }) {
  const own = conformance[name]
  if (!own || own.available === false) {
    return { status: 'unavailable', reason: own?.reason ?? 'not_run' }
  }
  if (own.failure) {
    return { status: 'rejected', failedGates: ['conformance did not finish'] }
  }
  const rounds = trials.filter(({ arm }) => arm === name)
  const complete = rounds.filter(({ failure }) => failure === null)
  const allRounds = trials.filter(({ arm }) => candidateOf(arm) === name)
  const failedGates = failedGatesOf(own, allRounds).filter((gate) => gate !== ignoredGate)
  const summary = complete.length > 0 ? summarizeArm(complete, corpusBytes) : null
  if (failedGates.length > 0) {
    return { status: 'rejected', failedGates, summary }
  }
  const overBudget = Object.entries(rules.budgets)
    .filter(([measure, budget]) => summary && summary.medians[measure] > budget)
    .map(([measure]) => measure)
  return {
    status: overBudget.length > 0 ? 'inadequate' : 'adequate',
    complete: complete.length === rules.schedule.rounds,
    overBudget,
    summary
  }
}

/** How far two arms that run the same code are apart, round by round. */
function controlNoise(trials) {
  const byRound = (arm) =>
    new Map(
      trials
        .filter((trial) => trial.arm === arm && trial.failure === null)
        .map(({ round: index, samples }) => [index, nearestRank(samples.match, 0.95)])
    )
  const [first, second] = [byRound('sqlite'), byRound('sqlite-control')]
  const ratios = [...first]
    .filter(([index]) => second.has(index))
    .map(([index, value]) => Math.max(value / second.get(index), second.get(index) / value))
  return ratios.length === 0
    ? null
    : {
        rounds: ratios.length,
        medianRatio: round(median(ratios)),
        largestRatio: round(Math.max(...ratios))
      }
}

function comparePaired(simpler, other, noise, { minimumSpeedup, minimumSavingMs }) {
  const speedups = simpler.summary.matchP95MsByRound.map(
    (value, index) => value / other.summary.matchP95MsByRound[index]
  )
  const medianSpeedup = round(median(speedups))
  const savingMs = round(simpler.summary.medians.matchP95Ms - other.summary.medians.matchP95Ms)
  return {
    medianSpeedup,
    smallestSpeedup: round(Math.min(...speedups)),
    savingMs,
    replaces:
      medianSpeedup >= minimumSpeedup &&
      savingMs >= minimumSavingMs &&
      Math.min(...speedups) > noise.largestRatio
  }
}

/** Applies the committed rules to the raw samples. It takes no threshold of its own. */
export function decideTrial({ rules, conformance, trials, corpusBytes, ignoredGate = null }) {
  const candidates = Object.fromEntries(
    rules.simplestFirst.map((name) => [
      name,
      judgeCandidate(name, { rules, conformance, trials, corpusBytes, ignoredGate })
    ])
  )
  const noise = controlNoise(trials)
  const passing = rules.simplestFirst.filter((name) =>
    ['adequate', 'inadequate'].includes(candidates[name].status)
  )
  const result = (outcome, adapter, reason, comparisons = {}) => ({
    outcome,
    adapter,
    reason,
    noise,
    comparisons,
    candidates
  })
  if (passing.length === 0) {
    return result('none', null, 'No candidate passed every gate.')
  }
  const [simplestPassing] = passing
  const incomplete = passing.filter((name) => !candidates[name].complete)
  if (incomplete.length > 0) {
    return result(
      'inconclusive',
      simplestPassing,
      `Rounds are missing for ${incomplete.join(', ')}.`
    )
  }
  if (!noise || noise.rounds < rules.schedule.rounds) {
    return result('inconclusive', simplestPassing, 'The control arm is incomplete.')
  }
  if (noise.medianRatio > rules.inconclusive.maximumMedianControlRatio) {
    return result('inconclusive', simplestPassing, 'Two identical arms differ too much.')
  }
  const adequate = passing.filter((name) => candidates[name].status === 'adequate')
  if (adequate.length === 0) {
    return result('none', null, 'No candidate is within every budget.')
  }
  const comparisons = {}
  let [chosen] = adequate
  for (const name of adequate.slice(1)) {
    comparisons[name] = {
      against: chosen,
      ...comparePaired(candidates[chosen], candidates[name], noise, rules.replacement)
    }
    if (comparisons[name].replaces) {
      chosen = name
    }
  }
  return result(
    chosen === adequate[0] ? 'simplest' : 'replaced',
    chosen,
    chosen === adequate[0]
      ? 'It passes every gate and budget, and nothing less simple is enough faster.'
      : `It is enough faster than ${adequate[0]}.`,
    comparisons
  )
}

/** Why a run is no evidence for its result. Being inconclusive or choosing another option isn't one. */
export function trialFailures({ conformance, trials, decision, teardown }, rules, everyCandidate) {
  const [baseline] = rules.simplestFirst
  const { status, failedGates = [] } = decision.candidates[baseline]
  const failures = []
  if (status === 'rejected') {
    failures.push(`${baseline} failed: ${failedGates.join(', ')}`)
  }
  if (decision.outcome === 'none') {
    failures.push(decision.reason)
  }
  if (teardown.leftovers > 0 || !teardown.temporaryFolderRemoved) {
    failures.push('The trial left a process, port or file behind.')
  }
  if (everyCandidate) {
    for (const arm of rules.schedule.arms) {
      const { available, reason, failure } = conformance[candidateOf(arm)]
      const finished = trials.filter((trial) => trial.arm === arm && trial.failure === null).length
      if (available === false) {
        failures.push(`${arm} is unavailable: ${reason}`)
      } else if (failure) {
        failures.push(`${arm} did not finish its gates: ${failure}`)
      } else if (finished < rules.schedule.rounds) {
        failures.push(`${arm} finished ${finished} of ${rules.schedule.rounds} rounds`)
      }
    }
  }
  return failures
}
