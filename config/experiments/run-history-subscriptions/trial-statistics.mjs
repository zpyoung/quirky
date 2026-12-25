function nearestRank(sorted, share) {
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)]
}

/** Median, quartiles and extremes. Nearest rank, so every value shown was measured. */
export function summarizeSamples(samples) {
  const sorted = samples.toSorted((left, right) => left - right)
  return {
    samples: sorted.length,
    min: sorted[0],
    p25: nearestRank(sorted, 0.25),
    median: nearestRank(sorted, 0.5),
    p75: nearestRank(sorted, 0.75),
    p95: nearestRank(sorted, 0.95),
    max: sorted.at(-1)
  }
}

function latencyMetrics(prefix, observers) {
  const { median, p95, max } = summarizeSamples(observers.flatMap((entry) => entry.latenciesMs))
  return {
    [`${prefix}LatencyP50Ms`]: median,
    [`${prefix}LatencyP95Ms`]: p95,
    [`${prefix}LatencyMaxMs`]: max
  }
}

function revisionsShown(observers) {
  const covered = observers.reduce((total, entry) => total + entry.changesCovered, 0)
  const skipped = observers.reduce((total, entry) => total + entry.revisionsSkipped, 0)
  return 1 - skipped / covered
}

/** Flattens one replay into the names `decision-criteria.json` uses. */
export function replayMetrics(result) {
  const audience = (name) => result.observers.filter((entry) => entry.audience === name)
  const observer = (id) => result.observers.find((entry) => entry.observerId === id)
  const total = (field) => result.observers.reduce((sum, entry) => sum + entry[field], 0)
  return {
    cpuMs: result.cpuMs,
    commitCpuMs: result.commitCpuMs,
    peakHeapBytes: result.peakHeapBytes,
    retainedHeapBytes: result.retainedHeapBytes,
    hostReads: result.hostReads,
    ...latencyMetrics('desktop', audience('desktop')),
    ...latencyMetrics('phone', audience('phone')),
    ...latencyMetrics('slow', audience('slow')),
    downlinkBytes: total('downlinkBytes'),
    uplinkBytes: total('uplinkBytes'),
    phoneDownlinkBytes: observer('phone').downlinkBytes,
    phoneLiveBytes: observer('phone').downlinkBytes - observer('phone').firstViewBytes,
    largestPayloadBytes: Math.max(...result.observers.map((entry) => entry.largestPayloadBytes)),
    refreshes: total('refreshes'),
    phoneRefreshes: observer('phone').refreshes,
    phoneFirstViewMs: observer('phone').firstViewMs,
    resumeMs: observer('phone-resuming').reconnectMs,
    expiredCursorMs: observer('phone-expired').reconnectMs,
    desktopRevisionsShown: revisionsShown(audience('desktop')),
    phoneRevisionsShown: revisionsShown(audience('phone'))
  }
}

/** One row per arm and size, each metric summarized over its trials. */
export function aggregateTrials(trials) {
  const groups = Object.values(Object.groupBy(trials, ({ arm, runs }) => `${arm}:${runs}`))
  return groups.map((group) => ({
    arm: group[0].arm,
    runs: group[0].runs,
    metrics: Object.fromEntries(
      Object.keys(group[0].metrics).map((metric) => [
        metric,
        summarizeSamples(group.map((trial) => trial.metrics[metric]))
      ])
    )
  }))
}

const REPEATED_METRICS = ['downlinkBytes', 'uplinkBytes', 'refreshes', 'hostReads']

/** The simulated schedule has no timing in it, so these must not vary between trials. */
export function findUnrepeatedMetrics(aggregates) {
  return aggregates.flatMap(({ arm, runs, metrics }) =>
    REPEATED_METRICS.filter(
      (metric) => metrics[metric] && metrics[metric].min !== metrics[metric].max
    ).map((metric) => `${arm} at ${runs} runs: ${metric}`)
  )
}
