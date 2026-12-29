const minutesBetween = (start, end) => {
  const value = (Date.parse(end) - Date.parse(start)) / 60_000
  return Number.isFinite(value) ? Math.max(0, value) : 0
}

const workflowPath = (run) => run.path.split('@')[0]
const workflowKey = (run) => run.workflow_id ?? workflowPath(run)

export function weightedPercentile(values, percentile) {
  const sorted = [...values].sort((a, b) => a.value - b.value)
  const target = sorted.reduce((sum, item) => sum + item.weight, 0) * percentile
  let seen = 0
  for (const item of sorted) {
    seen += item.weight
    if (seen >= target) {
      return item.value
    }
  }
  return null
}

function gateLatency(samples) {
  const green = []
  const slow = []
  const routes = { ordinary: [], escalated: [] }
  const failures = []
  for (const { run, jobs } of samples) {
    if (workflowPath(run) !== '.github/workflows/pr.yml' || run.event !== 'pull_request') {
      continue
    }
    const failed = jobs.filter(
      (job) =>
        job.completed_at &&
        ['failure', 'timed_out'].includes(job.conclusion) &&
        !job.name.startsWith('unit_selection_evidence /')
    )
    if (failed.length && run.created_at) {
      failures.push({
        value: Math.min(...failed.map((job) => minutesBetween(run.created_at, job.completed_at))),
        weight: 1
      })
    }
    const gate = jobs.find((job) => job.name === 'PR checks passed' && job.conclusion === 'success')
    if (!gate?.completed_at || !run.created_at) {
      continue
    }
    const minutes = minutesBetween(run.created_at, gate.completed_at)
    green.push({ value: minutes, weight: 1 })
    const planner = jobs.find((job) => job.name.startsWith('plan focused tests'))
    if (planner) {
      const route = planner.name.includes('[escalated]') ? 'escalated' : 'ordinary'
      routes[route].push({ value: minutes, weight: 1 })
    }
    if (minutes <= 15) {
      continue
    }
    let last
    for (const job of jobs) {
      if (
        !job.runner_name ||
        !job.completed_at ||
        job === gate ||
        job.name.startsWith('unit_selection_evidence /')
      ) {
        continue
      }
      if (!last || job.completed_at > last.completed_at) {
        last = job
      }
    }
    slow.push({
      id: run.id,
      minutes,
      attempts: run.run_attempt,
      lastJob: last?.name,
      queue: last?.created_at ? minutesBetween(last.created_at, last.started_at) : null,
      execution: last ? minutesBetween(last.started_at, last.completed_at) : null,
      gateWait: last ? minutesBetween(last.completed_at, gate.started_at) : null
    })
  }
  return {
    count: green.length,
    p50: weightedPercentile(green, 0.5),
    p90: weightedPercentile(green, 0.9),
    firstFailureP50: weightedPercentile(failures, 0.5),
    routes: Object.fromEntries(
      Object.entries(routes).map(([name, values]) => [
        name,
        {
          count: values.length,
          p50: weightedPercentile(values, 0.5),
          p90: weightedPercentile(values, 0.9)
        }
      ])
    ),
    p95: weightedPercentile(green, 0.95),
    slow: slow.sort((a, b) => b.minutes - a.minutes)
  }
}

export function runnerDemand(runs, samples) {
  const workflows = new Map()
  const pools = new Map()
  for (const run of runs) {
    if (!workflows.has(workflowKey(run))) {
      workflows.set(workflowKey(run), {
        workflow: workflowPath(run),
        runs: 0,
        sampledRuns: 0,
        runnerMinutes: 0,
        cancelledRunnerMinutes: 0,
        completedPrRuns: 0,
        completedPrRunnerMinutes: 0
      })
    }
    workflows.get(workflowKey(run)).runs++
  }
  let incompleteJobs = 0
  for (const { run, jobs, weight } of samples) {
    const row = workflows.get(workflowKey(run))
    row.sampledRuns++
    for (const job of jobs) {
      if (!job.runner_name || !job.started_at) {
        continue
      }
      if (!job.completed_at) {
        incompleteJobs++
        continue
      }
      const duration = minutesBetween(job.started_at, job.completed_at)
      const weighted = duration * weight
      row.runnerMinutes += weighted
      if (run.conclusion === 'cancelled') {
        row.cancelledRunnerMinutes += weighted
      }
      if (run.event === 'pull_request' && ['success', 'failure'].includes(run.conclusion)) {
        row.completedPrRunnerMinutes += weighted
      }
      const label = [...job.labels].sort().join(', ') || 'unknown'
      if (!pools.has(label)) {
        pools.set(label, { label, runnerMinutes: 0, waits: [] })
      }
      const pool = pools.get(label)
      pool.runnerMinutes += weighted
      if (job.created_at) {
        pool.waits.push({ value: minutesBetween(job.created_at, job.started_at), weight })
      }
    }
    if (run.event === 'pull_request' && ['success', 'failure'].includes(run.conclusion)) {
      row.completedPrRuns += weight
    }
  }
  return {
    populationRuns: runs.length,
    gateLatency: gateLatency(samples),
    sampledRuns: samples.length,
    incompleteJobs,
    workflows: [...workflows.values()]
      .map((row) => ({
        ...row,
        runnerMinutesPerCompletedPrRun: row.completedPrRuns
          ? row.completedPrRunnerMinutes / row.completedPrRuns
          : null
      }))
      .sort((a, b) => b.runnerMinutes - a.runnerMinutes),
    pools: [...pools.values()]
      .map(({ waits, ...pool }) => ({ ...pool, queueP95Minutes: weightedPercentile(waits, 0.95) }))
      .sort((a, b) => b.runnerMinutes - a.runnerMinutes)
  }
}

export function sampleWorkflowRuns(runs, perStratum = 6, random = Math.random) {
  const groups = new Map()
  for (const run of runs) {
    const key = `${workflowKey(run)}:${run.conclusion ?? run.status}`
    if (!groups.has(key)) {
      groups.set(key, [])
    }
    groups.get(key).push(run)
  }
  return [...groups.values()].flatMap((group) => {
    if (
      workflowPath(group[0]) === '.github/workflows/pr.yml' &&
      group[0].conclusion === 'success'
    ) {
      return group.map((run) => ({ run, weight: 1 }))
    }
    const shuffled = [...group]
    for (let index = shuffled.length - 1; index > 0; index--) {
      const target = Math.floor(random() * (index + 1))
      ;[shuffled[index], shuffled[target]] = [shuffled[target], shuffled[index]]
    }
    const selected = shuffled.slice(0, perStratum)
    return selected.map((run) => ({ run, weight: group.length / selected.length }))
  })
}
