import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { readActionsApi } from './ci-actions-api.mjs'
import { e2eFailureSummary } from './ci-e2e-failure-summary.mjs'
import { trackE2eFailures } from './ci-e2e-failure-tracking.mjs'
import {
  LAYOUT_ORACLE_HEADLESS_E2E_SPEC,
  MANAGED_SSH_E2E_SPEC_PREFIX,
  NODE_NETWORK_E2E_SPEC,
  QUIRKYD_SERVE_MODE_SWITCH_E2E_SPEC
} from './ci-e2e-job-selection.mjs'

export const E2E_RECORD_VERSION = 1
export const MARKDOWN_E2E_SPEC = 'tests/e2e/headless-serve-mobile-markdown.spec.ts'
const FIRST_PAINT_E2E_SPEC = 'tests/e2e/worktree-switch-first-paint.spec.ts'
const WORKFLOW_PATH = '.github/workflows/e2e.yml'
const PLAN_JOB = 'plan e2e request'
const SERVE_JOB = 'quirky serve Electron/quirkyd mode switch (D7)'
const NETWORK_JOB = 'ssh browser network route'
const MANAGED_JOB = 'ssh on managed quirkyd (Docker '
const FIRST_PAINT_STEP = 'Run worktree first-paint benchmark'
const SERVE_STEPS = {
  mode: 'Switch serve hosts on one profile',
  markdown: 'Phone Markdown on headless quirkyd serve',
  oracle: 'Layout oracle on headless serve (quirkyd and Electron)'
}

const succeeded = (entry) => entry?.conclusion === 'success'
const inTests = (file) => `tests/e2e/${file.replaceAll('\\', '/')}`

/** Every reported test by file. A test that never ran has no results, so it is not a pass. */
function testsByFile(report) {
  const files = new Map()
  const visit = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const file = inTests(spec.file ?? suite.file)
        const tests = files.get(file) ?? []
        tests.push({
          id: `${test.projectName}:${spec.id}`,
          place: `${test.projectName}:${spec.line}:${spec.column}:${spec.title}`,
          passed: ['expected', 'skipped'].includes(test.status) && test.results?.length > 0
        })
        files.set(file, tests)
      }
    }
    for (const child of suite.suites ?? []) {
      visit(child)
    }
  }
  for (const suite of report.suites ?? []) {
    visit(suite)
  }
  return files
}

const usable = (report) => report && Array.isArray(report.suites) && report.errors?.length === 0

/** Files of one full-suite shard whose every discovered test ran exactly once and passed. */
function provenShardFiles({ assignment, results }) {
  if (!usable(results)) {
    return []
  }
  const reported = testsByFile(results)
  return assignment.shards[assignment.selectedShard - 1].files.filter((file) => {
    const tests = reported.get(inTests(file)) ?? []
    const ids = tests.map((test) => test.id).sort()
    return (
      ids.length > 0 &&
      tests.every((test) => test.passed) &&
      isDeepStrictEqual(ids, [...assignment.testsByFile[file]].sort())
    )
  })
}

/** Files of one requested lane whose every reported test passed on every requested repeat. */
function provenLaneFiles({ lane, results }) {
  if (!usable(results)) {
    return []
  }
  const reported = testsByFile(results)
  return lane.specs.filter((file) => {
    const tests = reported.get(file) ?? []
    const repeats = new Map()
    for (const { place } of tests) {
      repeats.set(place, (repeats.get(place) ?? 0) + 1)
    }
    return (
      tests.length > 0 &&
      tests.every((test) => test.passed) &&
      [...repeats.values()].every((count) => count === lane.repeat)
    )
  })
}

function unprovenShardFiles(record, reports, jobs) {
  const shards = reports.filter(({ assignment }) => assignment)
  const plan = shards[0]?.assignment
  const samePlan = shards.every(
    ({ assignment }) =>
      assignment.sourceSha === record.source_sha &&
      isDeepStrictEqual(assignment.shards, plan.shards) &&
      isDeepStrictEqual(assignment.testsByFile, plan.testsByFile)
  )
  const indexes = shards.map(({ assignment }) => assignment.selectedShard)
  if (!plan || !samePlan || new Set(indexes).size !== indexes.length) {
    return null
  }
  const proven = new Set(shards.flatMap(provenShardFiles))
  const files = plan.shards
    .flatMap((shard) => shard.files)
    .filter((file) => !proven.has(file))
    .map(inTests)
  const benchmark = jobs
    .find((job) => job.name === `e2e 1-of-${plan.shards.length}`)
    ?.steps?.find((step) => step.name === FIRST_PAINT_STEP)
  return succeeded(benchmark) ? files : [...files, FIRST_PAINT_E2E_SPEC]
}

function unprovenLaneFiles(record, reports) {
  return record.lanes.flatMap((lane) => {
    const matching = reports.filter(({ lane: reported }) => isDeepStrictEqual(reported, lane))
    const proven = new Set(matching.length === 1 ? provenLaneFiles(matching[0]) : [])
    return lane.specs.filter((file) => !proven.has(file))
  })
}

function unprovenRoutes(record, jobs) {
  const serve = jobs.find((job) => job.name === SERVE_JOB)
  const managed = jobs.filter((job) => job.name.startsWith(MANAGED_JOB))
  const proven = {
    network: succeeded(jobs.find((job) => job.name === NETWORK_JOB)),
    managed: managed.length === record.managed_ssh_shards.length && managed.every(succeeded),
    ...Object.fromEntries(
      Object.entries(SERVE_STEPS).map(([route, name]) => [
        route,
        succeeded(serve?.steps?.find((step) => step.name === name))
      ])
    )
  }
  return Object.fromEntries(
    Object.keys(proven).map((route) => [route, record.routes[route] === true && !proven[route]])
  )
}

/**
 * Narrows a finished request to what its results do not prove passed, host by host, plus its own
 * specs in `changed`. With `changed: null`, or when full-suite evidence is absent or contradicts
 * itself, returns the original request so nothing is silently left out.
 */
export function planE2eRerun({ record, reports, jobs, changed = [] }) {
  const original = {
    test_files: record.full_suite ? '' : JSON.stringify(requestedSpecs(record)),
    hosts: record.full_suite ? null : originalHosts(record)
  }
  if (changed === null) {
    return { ...original, whole: true, reason: 'Could not list the changed files' }
  }
  const unproven = record.full_suite
    ? unprovenShardFiles(record, reports, jobs)
    : unprovenLaneFiles(record, reports)
  if (unproven === null) {
    return { ...original, whole: true, reason: 'Shard evidence is missing or inconsistent' }
  }
  const requested = new Set(
    record.full_suite
      ? reports.flatMap(({ assignment }) =>
          (assignment?.shards ?? []).flatMap((shard) => shard.files.map(inTests))
        )
      : record.lanes.flatMap((lane) => lane.specs)
  )
  const edited = changed.filter((file) => requested.has(file))
  const hosts = {
    general: [...new Set([...unproven, ...edited])].sort(),
    ...unprovenRoutes(record, jobs)
  }
  hosts.managed_specs = hosts.managed ? originalHosts(record).managed_specs : []
  const specs = hostSpecs(hosts)
  if (!specs.length) {
    throw new Error('Every spec in that run passed and none changed, so there is nothing to rerun')
  }
  return {
    test_files: JSON.stringify(specs),
    hosts,
    whole: false,
    reason: `${unproven.length} specs without a complete pass; ${edited.length} edited since`
  }
}

function originalHosts(record) {
  const { network, managed, mode, oracle, markdown } = record.routes
  const listed = record.managed_specs ? JSON.parse(record.managed_specs) : []
  const specs = listed.filter((spec) => spec.startsWith(MANAGED_SSH_E2E_SPEC_PREFIX))
  return {
    general: [...new Set(record.lanes.flatMap((lane) => lane.specs))].sort(),
    network,
    managed,
    mode,
    oracle,
    markdown,
    managed_specs: managed ? (specs.length ? specs : [MANAGED_SSH_E2E_SPEC_PREFIX]) : []
  }
}

function hostSpecs(hosts) {
  return [
    ...new Set([
      ...hosts.general,
      ...hosts.managed_specs,
      ...(hosts.network ? [NODE_NETWORK_E2E_SPEC] : []),
      ...(hosts.mode ? [QUIRKYD_SERVE_MODE_SWITCH_E2E_SPEC] : []),
      ...(hosts.oracle ? [LAYOUT_ORACLE_HEADLESS_E2E_SPEC] : []),
      ...(hosts.markdown ? [MARKDOWN_E2E_SPEC] : [])
    ])
  ].sort()
}

const requestedSpecs = (record) => hostSpecs(originalHosts(record))

async function pages(path, key, request) {
  const items = []
  for (let page = 1; ; page += 1) {
    const { [key]: batch } = await request(`${path}&per_page=100&page=${page}`)
    items.push(...batch)
    if (batch.length < 100) {
      return items
    }
  }
}

const artifactLane = (job) =>
  job.name === PLAN_JOB
    ? 'e2e-plan'
    : job.name.match(/^e2e (\d+-of-\d+)$/)
      ? `e2e-shard-${job.name.slice('e2e '.length)}`
      : job.name.match(/^changed e2e specs(?: (\d+)\/\d+)?$/)
        ? `e2e-changed-lane-${job.name.match(/ (\d+)\//)?.[1] ?? 1}`
        : null

/** Finds a finished manual run's record and results, each from the attempt that really ran it. */
export async function findRerunEvidence(runId, env, request) {
  if (!/^\d+$/.test(runId)) {
    throw new Error('rerun_of must be the ID of an E2E run')
  }
  const run = await request(`actions/runs/${runId}`)
  if (
    String(run.repository?.id) !== env.GITHUB_REPOSITORY_ID ||
    run.head_repository?.id !== run.repository.id ||
    run.path?.split('@')[0] !== WORKFLOW_PATH ||
    run.event !== 'workflow_dispatch' ||
    run.status !== 'completed'
  ) {
    throw new Error(`Run ${runId} is not a finished manual E2E run of this repository`)
  }
  const [latest, all, artifacts] = await Promise.all([
    pages(`actions/runs/${runId}/jobs?filter=latest`, 'jobs', request),
    pages(`actions/runs/${runId}/jobs?filter=all`, 'jobs', request),
    pages(`actions/runs/${runId}/artifacts?`, 'artifacts', request)
  ])
  const evidence = []
  for (const job of latest) {
    const lane = artifactLane(job)
    if (!lane || job.conclusion === 'skipped') {
      continue
    }
    // a partial rerun lists untouched jobs again under its own attempt number
    const attempt = Math.min(
      ...all
        .filter((other) => other.name === job.name && other.started_at === job.started_at)
        .map((other) => other.run_attempt)
    )
    const matches = artifacts.filter(({ name }) => name === `${lane}-attempt-${attempt}`)
    if (matches.length === 1 && !matches[0].expired && matches[0].digest) {
      evidence.push(matches[0])
    }
  }
  if (!evidence.some(({ name }) => name.startsWith('e2e-plan-attempt-'))) {
    throw new Error(
      `Run ${runId} has no request record (they are kept 14 days); request its specs directly`
    )
  }
  return {
    run_id: run.id,
    artifact_ids: evidence.map(({ id }) => id),
    jobs: latest.map(({ name, conclusion, steps }) => ({
      name,
      conclusion,
      steps: steps?.map((step) => ({ name: step.name, conclusion: step.conclusion }))
    }))
  }
}

/** Reads downloaded evidence, whichever directory layout the download action chose. */
export function readRerunEvidence(directory) {
  const read = (folder, name) => {
    try {
      return JSON.parse(readFileSync(join(folder, name), 'utf8'))
    } catch {
      return null
    }
  }
  const reports = []
  let record = null
  const visit = (folder) => {
    const plan = read(folder, 'request.json')
    if (plan) {
      record = plan
    }
    const assignment = read(folder, 'assignment.json')
    const lane = read(folder, 'lane.json')
    if (assignment || lane) {
      reports.push({ assignment, lane, results: read(folder, 'results.json') })
    }
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        visit(join(folder, entry.name))
      }
    }
  }
  visit(directory)
  if (record?.version !== E2E_RECORD_VERSION || !/^[a-f0-9]{40}$/.test(record.source_sha ?? '')) {
    throw new Error('The recorded E2E request is missing or from another format')
  }
  return { record, reports }
}

/** Files that differ between the recorded source and `ref`, or null when GitHub can't list all. */
async function changedFiles(sourceSha, ref, request) {
  try {
    const { files } = await request(`compare/${sourceSha}...${encodeURIComponent(ref)}?per_page=1`)
    return files.length < 300
      ? files.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean))
      : null
  } catch (error) {
    console.log(`Could not compare ${sourceSha} with ${ref}: ${error}`)
    return null
  }
}

function rerunSummary(runId, record, plan, reports) {
  const failures = reports
    .filter(({ results }) => usable(results))
    .flatMap(({ results }) => e2eFailureSummary(results).failures)
  const tracking = JSON.parse(
    readFileSync(new URL('../e2e-failure-tracking.json', import.meta.url), 'utf8')
  )
  const { known, untracked } = trackE2eFailures(failures, tracking)
  const list = (entries) =>
    [...new Set(entries.map(({ file }) => file))].sort().join(', ') || 'none'
  return [
    `### Rerun of ${runId}`,
    '',
    plan.whole
      ? `Runs the whole original request again. ${plan.reason}.`
      : '**Partial rerun. A pass here never stands in for the full suite.**',
    '',
    `- Recorded source: \`${record.source_sha}\``,
    `- Selected: ${plan.whole ? 'the original request' : `${JSON.parse(plan.test_files).length} specs (${plan.reason})`}`,
    `- New failures in that run: ${untracked.length} (${list(untracked)})`,
    `- Known tracked failures: ${known.length} (${list(known)})`,
    ''
  ].join('\n')
}

async function main([command, ...args], env = process.env) {
  const request = (path) => readActionsApi(path, env)
  const output = (values) =>
    appendFileSync(
      env.GITHUB_OUTPUT,
      Object.entries(values)
        .map(([name, value]) => `${name}=${value}\n`)
        .join('')
    )
  if (command === 'find') {
    const [runId, path] = args
    const evidence = await findRerunEvidence(runId, env, request)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(evidence))
    output({ artifact_ids: evidence.artifact_ids.join(',') })
  } else if (command === 'plan') {
    const [evidencePath, directory, path] = args
    const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'))
    const { record, reports } = readRerunEvidence(directory)
    const ref = env.REQUESTED_REF || record.source_sha
    const changed = env.REQUESTED_REF ? await changedFiles(record.source_sha, ref, request) : []
    const plan = planE2eRerun({ record, reports, jobs: evidence.jobs, changed })
    writeFileSync(
      path,
      JSON.stringify({
        ...plan,
        rerun_of: evidence.run_id,
        repeat: record.request.repeat,
        managed_ssh_shards: record.request.managed_ssh_shards
      })
    )
    output({ ref })
    const summary = rerunSummary(evidence.run_id, record, plan, reports)
    console.log(summary)
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary)
  } else {
    throw new Error('Usage: ci-e2e-rerun.mjs find|plan ...')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2))
}
