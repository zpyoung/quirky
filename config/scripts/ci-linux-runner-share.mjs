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

const isLinuxJob = (job) => job.labels.some((label) => label.startsWith('ubuntu'))
const isRunningMacOSJob = (job) =>
  job.status === 'in_progress' && job.labels.some((label) => label.startsWith('macos'))

/** Max-min fair share for a workload that could use every slot, given what the others want. */
export function fairRunnerShare(demands, limit = HOSTED_JOB_LIMIT) {
  let slots = limit
  let claimants = demands.length + 1
  for (const demand of [...demands].sort((a, b) => a - b)) {
    if (demand > slots / claimants) {
      break
    }
    slots -= demand
    claimants--
  }
  return Math.max(1, Math.floor(slots / claimants))
}

/** Group unfinished Linux jobs by the PR revision or manual run that wants them. */
export function linuxDemandByWorkload(runs) {
  const workloads = new Map()
  for (const { run, jobs } of runs) {
    const key = run.event === 'pull_request' ? `pr:${run.head_sha}` : `run:${run.id}`
    let demand = jobs.filter((job) => job.status !== 'completed' && isLinuxJob(job)).length
    // Unmarked preflights (mobile CI tools, docs-only, old workflows) will not fan out.
    const plansUnitShards = jobs.some(
      (job) =>
        job.name.startsWith('static analysis and typecheck') &&
        job.name.includes(UNIT_SHARDS_PLANNED_MARKER) &&
        job.status !== 'completed'
    )
    if (run.path.split('@')[0].endsWith('/pr.yml') && plansUnitShards) {
      demand += EXPECTED_UNIT_SHARDS
    }
    if (demand > 0) {
      workloads.set(key, (workloads.get(key) ?? 0) + demand)
    }
  }
  return workloads
}

/** PR checks and manual runs hold most Linux jobs, so inspect them before single-job workflows. */
function heaviestFirst(runs) {
  const light = (run) =>
    run.event === 'pull_request' && !run.path.split('@')[0].endsWith('/pr.yml') ? 1 : 0
  return [...runs].sort((a, b) => light(a) - light(b))
}

/**
 * Estimate how many hosted Linux jobs this workload can run at once right now.
 * Running macOS jobs already hold hosted slots, including this PR's own; queued ones do not yet.
 * Own Linux demand is the fair-share claimant, not another workload. Sampling is capped: with
 * more active runs than inspected, the estimate is incomplete and slots fall back to the minimum.
 * Throws when a request fails, so callers use their fixed default.
 */
export async function measureLinuxRunnerShare({
  env = process.env,
  request = (path) => readActionsApi(path, env, REQUEST_TIMEOUT_MS)
} = {}) {
  const pages = await Promise.all(
    ['in_progress', 'queued'].map((status) => request(`actions/runs?status=${status}&per_page=100`))
  )
  const own = (run) =>
    String(run.id) === env.GITHUB_RUN_ID ||
    (Boolean(env.QUIRKY_HEAD_SHA) &&
      run.event === 'pull_request' &&
      run.head_sha === env.QUIRKY_HEAD_SHA)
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
  const workloads = linuxDemandByWorkload(inspected.filter(({ run }) => !own(run)))
  const macRunning = inspected.reduce(
    (count, { jobs }) => count + jobs.filter(isRunningMacOSJob).length,
    0
  )
  const effectiveLimit = Math.max(0, HOSTED_JOB_LIMIT - macRunning)
  const complete =
    selected.length === active.length && pages.every((page) => !(page.total_count > 100))
  return {
    measuredAt: new Date().toISOString(),
    limit: HOSTED_JOB_LIMIT,
    effectiveLimit,
    macRunning,
    complete,
    workloads: Object.fromEntries(workloads),
    slots: complete
      ? fairRunnerShare([...workloads.values()], effectiveLimit)
      : CONTENTION_FALLBACK_SLOTS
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
