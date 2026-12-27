import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readActionsApi } from './ci-actions-api.mjs'

/** Standard hosted jobs this account's plan runs at once, all systems together. */
export const HOSTED_JOB_LIMIT = 40
// Two list requests plus this many job requests bound one advisory measurement.
const MAX_INSPECTED_RUNS = 20
const REQUESTS_AT_ONCE = 8
const REQUEST_TIMEOUT_MS = 8_000
// A marked PR still in preflight has not created its unit shards, so its queue looks empty.
const EXPECTED_UNIT_SHARDS = 14
/** pr.yml puts this in the preflight display name only when routing selected unit shards. */
export const UNIT_SHARDS_PLANNED_MARKER = '[unit-shards-planned]'
// Sampling cut short by contention overestimates; fall back to the smallest share instead.
const CONTENTION_FALLBACK_SLOTS = 1
// Full E2E fanout once the build finishes.
export const E2E_FULL_SHARD_COUNT = 16
const E2E_PLAN_JOB = 'plan e2e request'
const E2E_BUILD_JOB = 'build e2e app'
const E2E_SHARD_JOB = /^e2e \d+-of-/
// Advisory planners keep one PR fanout free even when no PR is active yet.
export const PR_RESERVE_SLOTS = EXPECTED_UNIT_SHARDS

const isLinuxJob = (job) => job.labels.some((label) => label.startsWith('ubuntu'))
const isRunningMacOSJob = (job) =>
  job.status === 'in_progress' && job.labels.some((label) => label.startsWith('macos'))

/** Max-min fair share for a workload that could use every slot, given what the others want. */
export function fairRunnerShare(demands, limit = HOSTED_JOB_LIMIT, minimum = 1) {
  let slots = limit
  let claimants = demands.length + 1
  for (const demand of [...demands].sort((a, b) => a - b)) {
    if (demand > slots / claimants) {
      break
    }
    slots -= demand
    claimants--
  }
  return Math.max(minimum, Math.floor(slots / claimants))
}

/** PR revisions outrank every other trigger; manual and scheduled runs are advisory. */
export const workloadPriority = (run) => (run.event === 'pull_request' ? 'pr' : 'advisory')

const workloadKey = (run) => (run.event === 'pull_request' ? `pr:${run.head_sha}` : `run:${run.id}`)

/** Demand per workload, including planned fanout not yet created as jobs. */
export function linuxWorkloads(runs) {
  const workloads = new Map()
  const entry = (run) => {
    const key = workloadKey(run)
    if (!workloads.has(key)) {
      workloads.set(key, {
        demand: 0,
        running: 0,
        priority: workloadPriority(run)
      })
    }
    return workloads.get(key)
  }
  for (const { run, jobs } of runs) {
    const unfinished = jobs.filter((job) => job.status !== 'completed' && isLinuxJob(job))
    let demand = unfinished.length
    const path = run.path.split('@')[0]
    // Unmarked preflights (mobile CI tools, docs-only, old workflows) will not fan out.
    const plansUnitShards = jobs.some(
      (job) =>
        job.name.startsWith('static analysis and typecheck') &&
        job.name.includes(UNIT_SHARDS_PLANNED_MARKER) &&
        job.status !== 'completed'
    )
    if (path.endsWith('/pr.yml') && plansUnitShards) {
      demand += EXPECTED_UNIT_SHARDS
    }
    // Full E2E: 16 `e2e N-of-16` jobs exist only after build. Job names (not run.path)
    // identify it, since called runs report the caller's path.
    const plansE2eShards =
      !jobs.some((job) => E2E_SHARD_JOB.test(job.name)) &&
      jobs.some(
        (job) =>
          (job.name === E2E_PLAN_JOB || job.name === E2E_BUILD_JOB) && job.status !== 'completed'
      )
    if (plansE2eShards) {
      demand += E2E_FULL_SHARD_COUNT
    }
    if (demand > 0) {
      const workload = entry(run)
      workload.demand += demand
      workload.running += unfinished.filter((job) => job.status === 'in_progress').length
    }
  }
  return workloads
}

/** Group unfinished Linux jobs by the PR revision or manual run that wants them. */
export function linuxDemandByWorkload(runs) {
  return new Map([...linuxWorkloads(runs)].map(([key, workload]) => [key, workload.demand]))
}

/**
 * PR planners fair-share against other PRs (running advisory jobs still hold slots).
 * Advisory planners reserve active PR demand (min. one PR fanout), then fair-share the rest.
 */
export function prioritizedRunnerShare({
  priority,
  prWorkloads = [],
  advisoryWorkloads = [],
  limit = HOSTED_JOB_LIMIT
}) {
  const prDemands = prWorkloads.map((workload) => workload.demand)
  if (priority === 'pr') {
    const advisoryRunning = advisoryWorkloads.reduce((sum, workload) => sum + workload.running, 0)
    const available = Math.max(0, limit - advisoryRunning)
    return {
      slots: fairRunnerShare(prDemands, available),
      reservedForPrs: Math.min(
        limit,
        prDemands.reduce((sum, demand) => sum + demand, 0)
      )
    }
  }
  const activePrDemand = prDemands.reduce((sum, demand) => sum + demand, 0)
  const reservedForPrs = Math.min(Math.max(activePrDemand, PR_RESERVE_SLOTS), Math.max(0, limit))
  const advisoryDemands = advisoryWorkloads.map((workload) => workload.demand)
  return {
    slots: fairRunnerShare(advisoryDemands, Math.max(0, limit - reservedForPrs), 0),
    reservedForPrs
  }
}

/** PR checks and manual runs hold most Linux jobs, so inspect them before single-job workflows. */
function heaviestFirst(runs) {
  const light = (run) =>
    run.event === 'pull_request' && !run.path.split('@')[0].endsWith('/pr.yml') ? 1 : 0
  return [...runs].sort((a, b) => light(a) - light(b))
}

/**
 * Estimate this workload's Linux slots. Only the exact own run is excluded (siblings compete);
 * running macOS jobs shrink the limit. Incomplete sampling falls back to the minimum.
 * Throws on request failure so callers keep their fixed default.
 */
export async function measureLinuxRunnerShare({
  env = process.env,
  request = (path) => readActionsApi(path, env, REQUEST_TIMEOUT_MS)
} = {}) {
  const pages = await Promise.all(
    ['in_progress', 'queued'].map((status) => request(`actions/runs?status=${status}&per_page=100`))
  )
  const own = (run) => String(run.id) === env.GITHUB_RUN_ID
  const active = [
    ...new Map(pages.flatMap((page) => page.workflow_runs).map((run) => [run.id, run])).values()
  ]
  // Own runs are inspected first so their running macOS jobs shrink the shared limit.
  const ownRuns = active.filter(own)
  const otherRuns = active.filter((run) => !own(run))
  const selected = [...ownRuns, ...heaviestFirst(otherRuns)].slice(0, MAX_INSPECTED_RUNS)
  const inspected = []
  for (let index = 0; index < selected.length; index += REQUESTS_AT_ONCE) {
    inspected.push(
      ...(await Promise.all(
        selected.slice(index, index + REQUESTS_AT_ONCE).map(async (run) => ({
          run,
          jobs: (await request(`actions/runs/${run.id}/jobs?per_page=100`)).jobs
        }))
      ))
    )
  }
  const others = linuxWorkloads(inspected.filter(({ run }) => !own(run)))
  const workloads = new Map([...others].map(([key, workload]) => [key, workload.demand]))
  const macRunning = inspected.reduce(
    (count, { jobs }) => count + jobs.filter(isRunningMacOSJob).length,
    0
  )
  const effectiveLimit = Math.max(0, HOSTED_JOB_LIMIT - macRunning)
  const complete =
    selected.length === active.length && pages.every((page) => !(page.total_count > 100))
  const ownInspected = inspected.filter(({ run }) => own(run))
  const priority =
    ownInspected.length > 0
      ? workloadPriority(ownInspected[0].run)
      : env.GITHUB_EVENT_NAME === 'pull_request'
        ? 'pr'
        : 'advisory'
  const prWorkloads = [...others.values()].filter((workload) => workload.priority === 'pr')
  const advisoryWorkloads = [...others.values()].filter(
    (workload) => workload.priority === 'advisory'
  )
  const share = prioritizedRunnerShare({
    priority,
    prWorkloads,
    advisoryWorkloads,
    limit: effectiveLimit
  })
  return {
    measuredAt: new Date().toISOString(),
    limit: HOSTED_JOB_LIMIT,
    effectiveLimit,
    macRunning,
    complete,
    priority,
    reservedForPrs: share.reservedForPrs,
    workloads: Object.fromEntries(workloads),
    slots: complete ? share.slots : priority === 'pr' ? CONTENTION_FALLBACK_SLOTS : 0
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const output = process.argv[2]
  if (!output) {
    throw new Error('Usage: ci-linux-runner-share.mjs OUTPUT')
  }
  const share = await measureLinuxRunnerShare()
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, `${JSON.stringify(share)}\n`)
  console.log(`Linux runner share: ${JSON.stringify(share)}`)
}
