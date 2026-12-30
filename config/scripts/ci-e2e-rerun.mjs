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

export const E2E_RECORD_VERSION = 2
export const MARKDOWN_E2E_SPEC = 'tests/e2e/headless-serve-mobile-markdown.spec.ts'
export const FIRST_PAINT_E2E_SPEC = 'tests/e2e/worktree-switch-first-paint.spec.ts'
const WORKFLOW_PATH = '.github/workflows/e2e.yml'
const PLAN_JOB = 'plan e2e request'
const SERVE_JOB = 'quirky serve Electron/quirkyd mode switch (D7)'
const NETWORK_JOB = 'ssh browser network route'
const managedJob = (shard) => `ssh on managed quirkyd (Docker ${shard})`
export const STORYBOOK_GROUPS = [1, 2, 3, 4]
const storybookJob = (group) => `Storybook browser batch group ${group}`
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
          passed:
            test.status === 'expected' &&
            test.results?.at(-1)?.status ===
              (test.expectedStatus === 'failed' ? 'failed' : 'passed')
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

/** A report can omit a whole test on every repeat; compare to independent discovery. */
function provenLaneFiles({ lane, discovery, results }) {
  if (!usable(discovery) || !usable(results)) {
    return []
  }
  const discovered = testsByFile(discovery)
  const reported = testsByFile(results)
  return lane.specs.filter((file) => {
    const expected = (discovered.get(file) ?? []).map(({ place }) => place).sort()
    const tests = reported.get(file) ?? []
    const places = tests.map(({ place }) => place).sort()
    return (
      expected.length > 0 &&
      tests.every((test) => test.passed) &&
      isDeepStrictEqual(places, expected.flatMap((place) => Array(lane.repeat).fill(place)).sort())
    )
  })
}

function sourceMatches(report, sourceSha) {
  // The tested ref can predate Playwright provenance metadata; the shard/lane
  // manifest already binds the checkout, but contradictory reporter metadata is unusable.
  const reported = report?.config?.metadata?.sourceCommit
  return reported == null || reported === sourceSha
}

function unprovenShardFiles(record, reports, jobs) {
  const shards = reports.filter(({ assignment }) => assignment)
  const plan = shards[0]?.assignment
  if (
    !Array.isArray(plan?.shards) ||
    !plan.testsByFile ||
    plan.shards.some(
      ({ files }) =>
        !Array.isArray(files) || files.some((file) => !Array.isArray(plan.testsByFile[file]))
    )
  ) {
    return null
  }
  const samePlan = shards.every(
    ({ assignment }) =>
      assignment.sourceSha === record.source_sha &&
      isDeepStrictEqual(assignment.shards, plan.shards) &&
      isDeepStrictEqual(assignment.testsByFile, plan.testsByFile)
  )
  const indexes = shards.map(({ assignment }) => assignment.selectedShard)
  if (
    !samePlan ||
    new Set(indexes).size !== indexes.length ||
    indexes.some((index) => !Number.isInteger(index) || index < 1 || index > plan.shards.length)
  ) {
    return null
  }
  const proven = new Set(
    shards
      .filter(({ results }) => sourceMatches(results, record.source_sha))
      .flatMap(provenShardFiles)
  )
  const files = plan.shards
    .flatMap((shard) => shard.files)
    .filter((file) => !proven.has(file))
    .map(inTests)
  const benchmark = jobs
    .find((job) => job.name === `e2e 1-of-${plan.shards.length}`)
    ?.steps?.find((step) => step.name === FIRST_PAINT_STEP)
  return { general: files, benchmark: !succeeded(benchmark) }
}

function unprovenLaneFiles(record, reports, jobs) {
  const general = new Set()
  let benchmark = false
  for (const lane of record.lanes) {
    const matching = reports.filter(
      ({ lane: reported, sourceSha }) =>
        sourceSha === record.source_sha && isDeepStrictEqual(reported, lane)
    )
    const name =
      lane.count === 1 ? 'changed e2e specs' : `changed e2e specs ${lane.index}/${lane.count}`
    const job = jobs.find((entry) => entry.name === name)
    // A successful Playwright run with a failed downstream check can still owe a UI receipt.
    const downstreamFailure =
      job &&
      !succeeded(job) &&
      succeeded(job.steps?.find((step) => step.name === 'Run changed E2E specs'))
    const candidate = matching[0]
    const proven = new Set(
      !downstreamFailure &&
        matching.length === 1 &&
        sourceMatches(candidate.results, record.source_sha) &&
        sourceMatches(candidate.discovery, record.source_sha)
        ? provenLaneFiles(candidate)
        : []
    )
    if (
      !succeeded(
        job?.steps?.find(
          (step) =>
            step.name === 'Require the harness proof to identify this revision and smoke spec'
        )
      )
    ) {
      proven.delete('tests/e2e/ui-evidence.spec.ts')
    }
    for (const file of lane.specs) {
      if (!proven.has(file)) {
        if (lane.benchmark) {
          benchmark = true
        } else {
          general.add(file)
        }
      }
    }
  }
  return { general: [...general].sort(), benchmark }
}

function unprovenRoutes(record, jobs) {
  const serve = jobs.find((job) => job.name === SERVE_JOB)
  const proven = {
    network: succeeded(jobs.find((job) => job.name === NETWORK_JOB)),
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
 * Narrow a request only with proof from the exact tested revision. A different checkout or
 * missing/contradictory shard inventory repeats the original scope, never credits older passes.
 */
export function planE2eRerun({ record, reports, jobs, sourceSha = record.source_sha }) {
  const original = originalHosts(record)
  const whole = (reason) => ({
    test_files: record.run_full_matrix ? '' : JSON.stringify(hostSpecs(original)),
    hosts: record.run_full_matrix ? null : original,
    managed_ssh_shards: record.managed_ssh_shards,
    headless: record.headless,
    whole: true,
    reason
  })
  if (sourceSha !== record.source_sha) {
    return whole('The requested source differs; previous passes do not apply')
  }
  const unproven = record.run_full_matrix
    ? unprovenShardFiles(record, reports, jobs)
    : unprovenLaneFiles(record, reports, jobs)
  if (!unproven) {
    return whole('Shard evidence is missing or inconsistent')
  }
  const managedShards = original.managed
    ? record.managed_ssh_shards.filter(
        (shard) => !succeeded(jobs.find((job) => job.name === managedJob(shard)))
      )
    : []
  const hosts = {
    ...unproven,
    ...unprovenRoutes(record, jobs),
    managed: managedShards.length > 0,
    managed_specs: managedShards.length ? original.managed_specs : [],
    storybook_groups: original.storybook_groups.filter(
      (group) => !succeeded(jobs.find((job) => job.name === storybookJob(group)))
    )
  }
  const specs = hostSpecs(hosts)
  if (!specs.length && !hosts.storybook_groups.length) {
    throw new Error('Every requested spec and host already passed, so there is nothing to rerun')
  }
  return {
    test_files: JSON.stringify(specs),
    hosts,
    managed_ssh_shards: managedShards.length ? managedShards : record.managed_ssh_shards,
    headless: record.run_full_matrix || record.headless,
    whole: false,
    reason: `${specs.length} specs without a complete pass${hosts.storybook_groups.length ? `; Storybook groups ${hosts.storybook_groups.join(', ')}` : ''}`
  }
}

function originalHosts(record) {
  const { network, managed, mode, oracle, markdown } = record.routes
  const listed = record.managed_specs ? JSON.parse(record.managed_specs) : []
  const specs = listed.filter((spec) => spec.startsWith(MANAGED_SSH_E2E_SPEC_PREFIX))
  return {
    general: [
      ...new Set(record.lanes.filter((lane) => !lane.benchmark).flatMap((lane) => lane.specs))
    ].sort(),
    benchmark: record.lanes.some((lane) => lane.benchmark),
    storybook_groups: record.storybook_groups,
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
      ...(hosts.benchmark ? [FIRST_PAINT_E2E_SPEC] : []),
      ...(hosts.network ? [NODE_NETWORK_E2E_SPEC] : []),
      ...(hosts.mode ? [QUIRKYD_SERVE_MODE_SWITCH_E2E_SPEC] : []),
      ...(hosts.oracle ? [LAYOUT_ORACLE_HEADLESS_E2E_SPEC] : []),
      ...(hosts.markdown ? [MARKDOWN_E2E_SPEC] : [])
    ])
  ].sort()
}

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

function artifactLane({ name }) {
  if (name === PLAN_JOB) {
    return 'e2e-plan'
  }
  const shard = /^e2e (\d+-of-\d+)$/.exec(name)
  if (shard) {
    return `e2e-shard-${shard[1]}`
  }
  const lane = /^changed e2e specs(?: (\d+)\/\d+)?$/.exec(name)
  return lane ? `e2e-changed-lane-${lane[1] ?? 1}` : null
}

/** Finds a finished manual run's record and results, each from the attempt that really ran it. */
export async function findRerunEvidence(runId, env, request) {
  if (!/^\d+$/.test(runId)) {
    throw new Error('rerun_of must be the ID of an E2E run')
  }
  const run = await request(`actions/runs/${runId}`)
  if (
    String(run.id) !== runId ||
    runId === env.GITHUB_RUN_ID ||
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
  // A partial Actions retry can relist old jobs (with their original start time). If the
  // planner itself ran again, earlier jobs cannot prove anything about its new checkout.
  const origin = (job) =>
    Math.min(
      ...all
        .filter((other) => other.name === job.name && other.started_at === job.started_at)
        .map((other) => other.run_attempt)
    )
  const planner = latest.find((job) => job.name === PLAN_JOB)
  const plannerAttempt = planner ? origin(planner) : Infinity
  const current = []
  const evidence = []
  for (const job of latest) {
    const attempt = origin(job)
    if (!Number.isFinite(attempt) || attempt < plannerAttempt) {
      continue
    }
    current.push({
      name: job.name,
      attempt,
      conclusion: job.conclusion,
      steps: job.steps?.map(({ name, conclusion }) => ({ name, conclusion }))
    })
    const lane = artifactLane(job)
    if (!lane || job.conclusion === 'skipped') {
      continue
    }
    const matches = artifacts.filter(({ name }) => name === `${lane}-attempt-${attempt}`)
    if (
      matches.length === 1 &&
      !matches[0].expired &&
      /^sha256:[a-f0-9]{64}$/.test(matches[0].digest ?? '')
    ) {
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
    jobs: current
  }
}

/** Reads downloaded evidence, whichever directory layout the download action chose. */
export function readRerunEvidence(directory, { recordOnly = false } = {}) {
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
      if (record) {
        throw new Error('More than one E2E request record was downloaded')
      }
      record = plan
    }
    if (!recordOnly) {
      const assignment = read(folder, 'assignment.json')
      const lane = read(folder, 'lane.json')
      if (assignment || lane) {
        reports.push({
          assignment,
          lane: lane?.lane ?? null,
          sourceSha: lane?.sourceSha,
          discovery: read(folder, 'discovery.json'),
          results: read(folder, 'results.json')
        })
      }
    }
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        visit(join(folder, entry.name))
      }
    }
  }
  visit(directory)
  if (
    record?.version !== E2E_RECORD_VERSION ||
    !/^[a-f0-9]{40}$/.test(record.source_sha ?? '') ||
    typeof record.run_full_matrix !== 'boolean' ||
    !Array.isArray(record.lanes) ||
    !Array.isArray(record.managed_ssh_shards) ||
    !Array.isArray(record.storybook_groups) ||
    !Array.isArray(record.project_specs) ||
    !record.routes
  ) {
    throw new Error('The recorded E2E request is missing or from another format')
  }
  return { record, reports }
}

function rerunSummary(evidence, record, plan, reports) {
  const available = reports.filter(({ results }) => usable(results))
  const failures = available.flatMap(({ results }) => e2eFailureSummary(results).failures)
  const incomplete = evidence.jobs.filter((job) => !succeeded(job) && job.conclusion !== 'skipped')
  const tracking = JSON.parse(
    readFileSync(new URL('../e2e-failure-tracking.json', import.meta.url), 'utf8')
  )
  const { known, untracked } = trackE2eFailures(failures, tracking)
  const list = (entries) =>
    [...new Set(entries.map(({ file }) => file))].sort().join(', ') || 'none'
  return [
    `### Rerun of ${evidence.run_id}`,
    '',
    '**A rerun never stands in for a full-suite run.**',
    ...(plan.whole ? [`Runs the whole original request again. ${plan.reason}.`] : []),
    '',
    `- Recorded source: \`${record.source_sha}\``,
    `- Tested source: \`${plan.source_sha}\``,
    `- Selected: ${plan.whole ? 'the original request' : plan.reason}`,
    `- Unsuccessful jobs: ${incomplete.map((job) => job.name).join(', ') || 'none'}`,
    `- Usable Playwright reports: ${available.length}`,
    ...(available.length
      ? [
          `- Untracked failures in available reports: ${untracked.length} (${list(untracked)})`,
          `- Tracked failures in available reports: ${known.length} (${list(known)})`
        ]
      : []),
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
  } else if (command === 'source') {
    const { record } = readRerunEvidence(args[0], { recordOnly: true })
    output({ source_sha: record.source_sha })
  } else if (command === 'plan') {
    const [evidencePath, directory, path, sourceSha] = args
    const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'))
    const { record, reports } = readRerunEvidence(directory)
    const plan = {
      ...planE2eRerun({ record, reports, jobs: evidence.jobs, sourceSha }),
      source_sha: sourceSha
    }
    writeFileSync(
      path,
      JSON.stringify({
        ...plan,
        rerun_of: evidence.run_id,
        evidence: {
          artifact_ids: evidence.artifact_ids,
          jobs: evidence.jobs.map(({ name, attempt, conclusion }) => ({
            name,
            attempt,
            conclusion
          }))
        },
        repeat: record.repeat,
        profile_mobile_web: record.profile_mobile_web,
        project_specs: record.project_specs,
        allow_sharing: Boolean(record.build_key)
      })
    )
    const summary = rerunSummary(evidence, record, plan, reports)
    console.log(summary)
    appendFileSync(env.GITHUB_STEP_SUMMARY, summary)
  } else {
    throw new Error('Usage: ci-e2e-rerun.mjs find|source|plan ...')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2))
}
