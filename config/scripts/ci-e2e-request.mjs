import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readActionsApi } from './ci-actions-api.mjs'
import {
  LAYOUT_ORACLE_HEADLESS_E2E_SPEC,
  MANAGED_SSH_E2E_SPEC_PREFIX,
  NODE_NETWORK_E2E_SPEC,
  QUIRKYD_SERVE_MODE_SWITCH_E2E_SPEC,
  isDedicatedE2eSpec,
  managedSshShards,
  parseE2eSpecs,
  selectGeneralE2eSpecs,
  selectManagedSshE2eSpecs
} from './ci-e2e-job-selection.mjs'
import {
  E2E_RECORD_VERSION,
  FIRST_PAINT_E2E_SPEC,
  MARKDOWN_E2E_SPEC,
  STORYBOOK_GROUPS
} from './ci-e2e-rerun.mjs'
import { balanceFiles, readTimingBaseline } from './ci-shard-assignment.mjs'
import { PR_RESERVE_SLOTS, measureLinuxRunnerShare } from './ci-linux-runner-share.mjs'

const WORKFLOW_PATH = '.github/workflows/e2e.yml'
const BUILD_JOB = 'build e2e app'
const PLAN_JOB = 'plan e2e request'
const FULL_SUITE_SHARDS = 16
// When demand cannot be measured, assume one PR fanout is competing for the pool.
const PR_FALLBACK_SLOTS = PR_RESERVE_SLOTS
const LANE_BUDGET_MS = 600_000
const MAX_LANES = 6
const MAX_REPEATS = 20
// Allow five minutes for checkout, dependencies and artifact transfers.
const MAX_TEST_MS = 40 * 60_000

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Each lane is one Playwright invocation. Split files before assigning whole repeats per lane. */
export function planChangedLanes(specs, timings, repeat = 1) {
  if (!specs.length) {
    return []
  }
  const once = balanceFiles(specs, 1, timings).shards[0].durationMs
  const wanted = Math.min(MAX_LANES, Math.ceil((once * repeat) / LANE_BUDGET_MS))
  let count = Math.min(
    specs.length,
    Math.max(Math.ceil(wanted / repeat), Math.ceil(once / MAX_TEST_MS))
  )
  let shards = balanceFiles(specs, count, timings).shards
  while (
    count < specs.length &&
    shards.some((shard) => shard.durationMs > MAX_TEST_MS && shard.files.length > 1)
  ) {
    shards = balanceFiles(specs, ++count, timings).shards
  }
  const lanes = shards.flatMap(({ files, durationMs }) => {
    const maxRepeats = Math.max(1, Math.floor(MAX_TEST_MS / durationMs))
    const groups = Math.min(
      repeat,
      Math.max(Math.ceil((wanted * durationMs) / once), Math.ceil(repeat / maxRepeats))
    )
    return Array.from({ length: groups }, (_, index) => ({
      specs: files,
      repeat: Math.floor(repeat / groups) + Number(index < repeat % groups)
    }))
  })
  if (lanes.length > 256) {
    throw new Error('Too many E2E lanes for one matrix; split this request')
  }
  return lanes.map((lane, index) => ({ ...lane, index: index + 1, count: lanes.length }))
}

/**
 * At most half the (PR-reserved) share, min. 1. No per-planner floor: concurrent manual
 * planners would each claim it over the reserve. Low parallelism is timeout-safe: each
 * shard's files are fixed at 1/16 and its 30m cap runs from job start, so only waves
 * serialize (worst case 16x30m, inside the build artifact's 1-day retention).
 */
export function fullSuiteParallelism(slots) {
  return Math.min(FULL_SUITE_SHARDS, Math.max(1, Math.floor(slots / 2)))
}

function repeatCount(value) {
  const repeat = Number(value || '1')
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > MAX_REPEATS) {
    throw new Error(`repeat_each must be a whole number from 1 to ${MAX_REPEATS}`)
  }
  return repeat
}

/** Turn workflow inputs into lanes and the identities that builds and duplicate requests share. */
export function planE2eRequest(env, { sourceSha, workflowBytes, timings, rerun = null }) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha) || (rerun && rerun.source_sha !== sourceSha)) {
    throw new Error('Unresolved E2E source commit or rerun checkout differs from its plan')
  }
  const hosts = rerun?.hosts
  const testFiles = rerun ? rerun.test_files : (env.TEST_FILES_JSON ?? '')
  const specs = testFiles === '' ? [] : [...new Set(parseE2eSpecs(testFiles))].sort()
  if (!rerun && testFiles !== '' && !specs.length) {
    throw new Error('test_files is an empty list; omit it to run the full suite')
  }
  const requestedRepeat = repeatCount(env.REPEAT_EACH)
  const repeat = !env.REPEAT_EACH && rerun ? repeatCount(rerun.repeat) : requestedRepeat
  const general = hosts ? hosts.general : selectGeneralE2eSpecs(specs)
  if (requestedRepeat > 1 && !general.length) {
    throw new Error('repeat_each applies only to specs in the changed-spec lane')
  }
  const full = testFiles === ''
  const routes = {
    network: hosts?.network ?? (full || specs.includes(NODE_NETWORK_E2E_SPEC)),
    managed:
      hosts?.managed ??
      (full || specs.some((spec) => spec.startsWith(MANAGED_SSH_E2E_SPEC_PREFIX))),
    mode: hosts?.mode ?? (full || specs.includes(QUIRKYD_SERVE_MODE_SWITCH_E2E_SPEC)),
    oracle: hosts?.oracle ?? (full || specs.includes(LAYOUT_ORACLE_HEADLESS_E2E_SPEC)),
    markdown: hosts?.markdown ?? (full || specs.includes(MARKDOWN_E2E_SPEC))
  }
  const managedSpecs = full
    ? ''
    : JSON.stringify(
        routes.managed
          ? selectManagedSshE2eSpecs(JSON.stringify(hosts?.managed_specs ?? specs))
          : []
      )
  const sshShards =
    env.MANAGED_SSH_SHARDS && env.MANAGED_SSH_SHARDS !== 'auto'
      ? JSON.parse(env.MANAGED_SSH_SHARDS)
      : (rerun?.managed_ssh_shards ?? managedSshShards(managedSpecs))
  const storybookGroups =
    hosts?.storybook_groups ??
    (full || general.some((spec) => spec.startsWith('tests/e2e/storybook-'))
      ? STORYBOOK_GROUPS
      : [])
  const serve = routes.mode || routes.oracle || routes.markdown
  if (
    specs.some(
      (spec) =>
        isDedicatedE2eSpec(spec) &&
        !spec.startsWith(MANAGED_SSH_E2E_SPEC_PREFIX) &&
        spec !== NODE_NETWORK_E2E_SPEC &&
        spec !== QUIRKYD_SERVE_MODE_SWITCH_E2E_SPEC &&
        spec !== LAYOUT_ORACLE_HEADLESS_E2E_SPEC
    )
  ) {
    throw new Error('Requested dedicated spec has no E2E job in this workflow')
  }
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.CALLED_WORKFLOW !== 'true'
  // Releases always build and run their own tag; nothing from an earlier run stands in for it.
  const shared =
    manual &&
    !env.REQUESTED_REF?.startsWith('refs/tags/') &&
    env.GITHUB_ACTOR !== 'github-actions[bot]' &&
    rerun?.allow_sharing !== false
  const recipe = {
    workflow: createHash('sha256').update(workflowBytes).digest('hex'),
    profileMobileWeb: env.PROFILE_MOBILE_WEB === 'true' || rerun?.profile_mobile_web === true
  }
  const projectSpecs = rerun?.project_specs ?? general
  const headless = rerun?.headless === true
  const benchmark = hosts?.benchmark === true
  const lanes = planChangedLanes(general, timings, repeat)
  if (benchmark) {
    lanes.push({ specs: [FIRST_PAINT_E2E_SPEC], repeat: 1, benchmark: true })
    for (const [index, lane] of lanes.entries()) {
      lane.index = index + 1
      lane.count = lanes.length
    }
    if (lanes.length > 256) {
      throw new Error('Too many E2E lanes for one matrix; split this request')
    }
  }
  const suite = {
    ...recipe,
    specs,
    repeat,
    sshShards,
    ...(rerun && { rerun: { of: rerun.rerun_of, hosts, projectSpecs, headless } })
  }
  return {
    source_sha: sourceSha,
    full_suite: full && !rerun,
    run_full_matrix: full,
    managed_specs: managedSpecs,
    repeat,
    project_specs: projectSpecs,
    headless,
    profile_mobile_web: recipe.profileMobileWeb,
    storybook_groups: storybookGroups,
    storybook_group_count: STORYBOOK_GROUPS.length,
    routes: { ...routes, serve, glibc: serve || routes.managed },
    needs_build: lanes.length > 0 || storybookGroups.length > 0 || serve || routes.managed,
    lanes,
    managed_ssh_shards: sshShards,
    build_key: shared ? digest({ sourceSha, recipe }) : '',
    request_key: shared ? digest({ sourceSha, suite }) : ''
  }
}

const runUrl = (env, id) =>
  `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${id}`

/** Only this repository's own manual E2E runs may supply a build or stand for a request. */
async function trustedRun(artifact, env, request) {
  const { id, repository_id: repository, head_repository_id: head } = artifact.workflow_run ?? {}
  if (
    String(repository) !== env.GITHUB_REPOSITORY_ID ||
    head !== repository ||
    String(id) === env.GITHUB_RUN_ID
  ) {
    return null
  }
  const run = await request(`actions/runs/${id}`)
  return run.id === id &&
    run.event === 'workflow_dispatch' &&
    run.head_sha === env.GITHUB_WORKFLOW_SHA &&
    run.run_attempt === 1 &&
    run.path?.split('@')[0] === WORKFLOW_PATH
    ? run
    : null
}

const named = async (name, request) =>
  (await request(`actions/artifacts?per_page=100&name=${name}`)).artifacts.filter(
    (artifact) => artifact.name === name && !artifact.expired
  )

// Reruns can replace artifacts or reuse another attempt's outputs. Only admit first attempts.
async function completedJob(id, name, request) {
  const { jobs } = await request(`actions/runs/${id}/attempts/1/jobs?per_page=100`)
  return jobs.some((job) => job.name === name && job.conclusion === 'success')
}

/** Find a finished build of the same source and recipe, or null to build here. */
export async function findReusableBuild(buildKey, env, request, now = Date.now()) {
  if (!buildKey) {
    return null
  }
  for (const artifact of await named(`e2e-build-${buildKey}`, request)) {
    if (
      !/^sha256:[a-f0-9]{64}$/.test(artifact.digest ?? '') ||
      !(Date.parse(artifact.expires_at) > now)
    ) {
      continue
    }
    const run = await trustedRun(artifact, env, request)
    if (!run) {
      continue
    }
    if (await completedJob(run.id, BUILD_JOB, request)) {
      return { artifactId: artifact.id, runId: run.id }
    }
  }
  return null
}

/**
 * Find an earlier identical request that is still running or already passed. A failed or
 * cancelled one does not count, so a retry always runs.
 */
export async function findIdenticalRequest(requestKey, claimId, env, request) {
  const claim = await request(`actions/artifacts/${claimId}`)
  // GitHub does not issue artifact IDs in time order, so an ID only breaks a tie.
  const claimedAt = Date.parse(claim.created_at)
  for (const artifact of await named(`e2e-request-${requestKey}`, request)) {
    const requestedAt = Date.parse(artifact.created_at)
    const earlier = requestedAt < claimedAt || (requestedAt === claimedAt && artifact.id < claim.id)
    if (!earlier) {
      continue
    }
    const run = await trustedRun(artifact, env, request)
    if (
      run &&
      (run.conclusion === 'success' ||
        (run.status !== 'completed' && (await completedJob(run.id, PLAN_JOB, request))))
    ) {
      return run
    }
  }
  return null
}

function publish(outputs, env) {
  const lines = Object.entries(outputs).map(
    ([name, value]) => `${name}=${typeof value === 'object' ? JSON.stringify(value) : value}\n`
  )
  appendFileSync(env.GITHUB_OUTPUT, lines.join(''))
}

async function main([command, ...args], env = process.env) {
  const request = (path) => readActionsApi(path, env)
  if (command === 'plan') {
    const [sourceSha, record, rerunPath] = args
    const rerun = rerunPath ? JSON.parse(readFileSync(rerunPath, 'utf8')) : null
    const plan = planE2eRequest(env, {
      sourceSha,
      rerun,
      workflowBytes: readFileSync(WORKFLOW_PATH),
      timings: readTimingBaseline('e2e').timings
    })
    let parallel = FULL_SUITE_SHARDS
    if (plan.run_full_matrix && plan.build_key) {
      try {
        const share = await measureLinuxRunnerShare({ env })
        parallel = fullSuiteParallelism(share.slots)
        console.log(
          `Runner share: priority=${share.priority} slots=${share.slots} reservedForPrs=${share.reservedForPrs} complete=${share.complete}`
        )
      } catch (error) {
        // Unknown demand must not claim the whole pool a concurrent PR planner may own.
        parallel = fullSuiteParallelism(PR_FALLBACK_SLOTS)
        console.log(`Runner demand unavailable; using ${parallel} shards at once. ${error}`)
      }
    }
    publish({ ...plan, max_parallel: parallel }, env)
    mkdirSync(dirname(record), { recursive: true })
    const recorded = {
      version: E2E_RECORD_VERSION,
      ...plan,
      max_parallel: parallel,
      rerun_of: rerun?.rerun_of ?? null,
      rerun_evidence: rerun?.evidence
    }
    writeFileSync(record, `${JSON.stringify(recorded, null, 2)}\n`)
    appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      `Source \`${sourceSha}\`; ${plan.lanes.length} changed-spec lanes; up to ${parallel} full-suite shards at once.\n`
    )
  } else if (command === 'claim') {
    let earlier = null
    try {
      earlier = await findIdenticalRequest(args[0], args[1], env, request)
    } catch (error) {
      console.log(`Could not check for an identical request; continuing. ${error}`)
    }
    if (earlier) {
      const state = earlier.status === 'completed' ? 'already passed' : 'is already running'
      console.log(
        `::error title=Duplicate E2E request::The same source, specs and options ${state}: ${runUrl(env, earlier.id)}. Use that run. To sample a flaky spec, set repeat_each.`
      )
      process.exitCode = 1
    }
  } else if (command === 'find-build') {
    let build = null
    try {
      build = await findReusableBuild(args[0], env, request)
    } catch (error) {
      console.log(`Build lookup failed; building here. ${error}`)
    }
    publish(
      { reused: Boolean(build), artifact_id: build?.artifactId ?? '', run_id: build?.runId ?? '' },
      env
    )
    if (build) {
      appendFileSync(
        env.GITHUB_STEP_SUMMARY,
        `Found a completed build of this source at ${runUrl(env, build.runId)}.\n`
      )
    }
  } else {
    throw new Error('Usage: ci-e2e-request.mjs plan|claim|find-build ...')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2))
}
