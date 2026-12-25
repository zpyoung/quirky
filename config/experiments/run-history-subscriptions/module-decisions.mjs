import { summarizeSamples } from './trial-statistics.mjs'

const constant = (value) => summarizeSamples([value])

function observations(rule, decision, aggregates, footprint) {
  if (rule.metric === 'gzipBytes') {
    return [
      {
        runs: null,
        reference: constant(footprint.arms[decision.reference].gzipBytes),
        candidate: constant(footprint.arms[decision.candidate].gzipBytes)
      }
    ]
  }
  if (rule.metric === 'sourceLines') {
    const lines = footprint.sourceLines[decision.id]
    return [
      {
        runs: null,
        reference: constant(lines.reference),
        candidate: constant(lines.candidate)
      }
    ]
  }
  const find = (arm, runs) => {
    const row = aggregates.find((entry) => entry.arm === arm && entry.runs === runs)
    if (!row?.metrics[rule.metric]) {
      throw new Error(`No ${rule.metric} for ${arm} at ${runs} runs`)
    }
    return row.metrics[rule.metric]
  }
  return rule.runs.map((runs) => ({
    runs,
    reference: find(decision.reference, runs),
    candidate: find(decision.candidate, runs)
  }))
}

function meets(rule, { reference, candidate }) {
  if (rule.addedBytes !== undefined) {
    return candidate.median - reference.median <= rule.addedBytes
  }
  // A heap that shrank during a replay gives no ratio to judge.
  if (reference.median <= 0) {
    return false
  }
  const withinRatio = candidate.median <= rule.ratio * reference.median
  return rule.kind === 'gain' ? withinRatio && candidate.p75 < reference.p25 : withinRatio
}

function outcomeOf(decision, rules) {
  if (rules.every((rule) => rule.met)) {
    return decision.outcomes.adopt
  }
  if (!rules.some((rule) => rule.kind === 'gain' && rule.met)) {
    return decision.outcomes.keep
  }
  return `inconclusive: defer, and ${decision.outcomes.keep}`
}

/** Applies the predeclared rules. Nothing here may be tuned after seeing a result. */
export function decideModules(criteria, aggregates, footprint) {
  return criteria.decisions.map((decision) => {
    const rules = decision.rules.map((rule) => {
      const observed = observations(rule, decision, aggregates, footprint).map((entry) => ({
        ...entry,
        met: meets(rule, entry)
      }))
      return { ...rule, observed, met: observed.every((entry) => entry.met) }
    })
    return {
      id: decision.id,
      question: decision.question,
      reference: decision.reference,
      candidate: decision.candidate,
      outcome: outcomeOf(decision, rules),
      rules
    }
  })
}
