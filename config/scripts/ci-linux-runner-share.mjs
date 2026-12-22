import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readActionsApi } from './ci-actions-api.mjs'

/** Standard hosted jobs this account's plan runs at once, all systems together. */
export const HOSTED_JOB_LIMIT = 40
const MAX_INSPECTED_RUNS = 80
const REQUESTS_AT_ONCE = 8
const REQUEST_TIMEOUT_MS = 8_000
// A PR still in preflight has not created its unit shards, so its queue looks empty.
const EXPECTED_UNIT_SHARDS = 14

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
    let demand = jobs.filter(
      (job) => job.status !== 'completed' && job.labels.some((label) => label.startsWith('ubuntu'))
    ).length
    if (
      run.path.split('@')[0].endsWith('/pr.yml') &&
      jobs.some((job) => job.name.startsWith('static analysis') && job.status !== 'completed')
    ) {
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
 * With too many active runs to inspect, it counts the heaviest ones: demand it leaves out can only
 * make the share too large. Throws when a request fails, so callers use their fixed default.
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
  ].filter((run) => !own(run))
  const selected = heaviestFirst(active).slice(0, MAX_INSPECTED_RUNS)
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
  const workloads = linuxDemandByWorkload(inspected)
  return {
    measuredAt: new Date().toISOString(),
    limit: HOSTED_JOB_LIMIT,
    complete: selected.length === active.length && pages.every((page) => page.total_count <= 100),
    workloads: Object.fromEntries(workloads),
    slots: fairRunnerShare([...workloads.values()])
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
