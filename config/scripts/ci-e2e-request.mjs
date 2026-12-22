import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readActionsApi } from './ci-actions-api.mjs'
import {
  classifyE2eJobs,
  managedSshShards,
  parseE2eSpecs,
  selectGeneralE2eSpecs
} from './ci-e2e-job-selection.mjs'
import { balanceFiles, readTimingBaseline } from './ci-shard-assignment.mjs'
import { measureLinuxRunnerShare } from './ci-linux-runner-share.mjs'

const WORKFLOW_PATH = '.github/workflows/e2e.yml'
const BUILD_JOB = 'build e2e app'
const FULL_SUITE_SHARDS = 14
const LEAST_PARALLEL = 4
const LANE_BUDGET_MS = 600_000
const MAX_LANES = 6
const MAX_REPEATS = 20
// A reused build must outlive the longest consumer job and its queue.
const REUSE_MARGIN_MS = 3 * 60 * 60 * 1000

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/**
 * Split changed specs into lanes of about ten minutes. Repeats of a few specs split by repeat, so
 * every lane runs every spec and the repeat counts add up to the request.
 */
export function planChangedLanes(specs, timings, repeat = 1) {
  if (!specs.length) {
    return []
  }
  const once = balanceFiles(specs, 1, timings).shards[0].durationMs
  const wanted = Math.min(MAX_LANES, Math.ceil((once * repeat) / LANE_BUDGET_MS))
  if (repeat > 1) {
    const count = Math.min(wanted, repeat)
    return Array.from({ length: count }, (_, index) => ({
      index: index + 1,
      count,
      specs,
      repeat: Math.floor(repeat / count) + Number(index < repeat % count)
    }))
  }
  const count = Math.min(wanted, specs.length)
  return balanceFiles(specs, count, timings).shards.map((shard, index) => ({
    index: index + 1,
    count,
    specs: shard.files,
    repeat: 1
  }))
}

/** Background suites take at most half of a fair share, so ready PRs keep starting. */
export function fullSuiteParallelism(slots) {
  return Math.min(FULL_SUITE_SHARDS, Math.max(LEAST_PARALLEL, Math.floor(slots / 2)))
}

function repeatCount(value) {
  const repeat = Number(value || '1')
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > MAX_REPEATS) {
    throw new Error(`repeat_each must be a whole number from 1 to ${MAX_REPEATS}`)
  }
  return repeat
}

/** Turn workflow inputs into lanes and the identities that builds and duplicate requests share. */
export function planE2eRequest(env, { sourceSha, workflowBytes, timings }) {
  if (!/^[a-f0-9]{40}$/.test(sourceSha)) {
    throw new Error('Unresolved E2E source commit')
  }
  const testFiles = env.TEST_FILES_JSON ?? ''
  const specs = testFiles === '' ? [] : [...new Set(parseE2eSpecs(testFiles))].sort()
  if (testFiles !== '' && !specs.length) {
    throw new Error('test_files is an empty list; omit it to run the full suite')
  }
  const repeat = repeatCount(env.REPEAT_EACH)
  if (repeat > 1 && !selectGeneralE2eSpecs(specs).length) {
    throw new Error('repeat_each applies only to specs in the changed-spec lane')
  }
  const sshShards =
    env.MANAGED_SSH_SHARDS && env.MANAGED_SSH_SHARDS !== 'auto'
      ? JSON.parse(env.MANAGED_SSH_SHARDS)
      : managedSshShards(testFiles)
  const ref = (env.REQUESTED_REF ?? '').replace(/^refs\/heads\//, '')
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.CALLED_WORKFLOW !== 'true'
  // Releases always build and run their own tag; nothing from an earlier run stands in for it.
  const shared =
    manual && !ref.startsWith('refs/tags/') && env.GITHUB_ACTOR !== 'github-actions[bot]'
  const recipe = {
    workflow: createHash('sha256').update(workflowBytes).digest('hex'),
    layoutOwner: env.LAYOUT_OWNER ?? '',
    profileMobileWeb: env.PROFILE_MOBILE_WEB === 'true'
  }
  const suite = { ...recipe, specs, repeat, sshShards }
  return {
    source_sha: sourceSha,
    needs_build: testFiles === '' || classifyE2eJobs(testFiles).e2e_needs_build,
    lanes: planChangedLanes(selectGeneralE2eSpecs(specs), timings, repeat),
    managed_ssh_shards: sshShards,
    build_key: shared ? digest({ sourceSha, recipe }) : '',
    request_key: shared ? digest({ sourceSha, suite }) : '',
    // A branch replaces its own older request. Commits never go stale, and agents share the default branch.
    supersede_key:
      shared && ref && !sourceSha.startsWith(ref) && ref !== env.DEFAULT_BRANCH
        ? digest({ ref, suite })
        : ''
  }
}

const runUrl = (env, id) =>
  `${env.GITHUB_SERVER_URL ?? 'https://github.com'}/${env.GITHUB_REPOSITORY}/actions/runs/${id}`

/** Only this repository's own manual E2E runs may supply a build or stand for a request. */
async function trustedRun(artifact, env, request) {
  const { id, repository_id: repository, head_repository_id: head } = artifact.workflow_run ?? {}
  if (String(repository) !== env.GITHUB_REPOSITORY_ID || head !== repository) {
    return null
  }
  const run = await request(`actions/runs/${id}`)
  return run.id === id &&
    run.event === 'workflow_dispatch' &&
    run.path?.split('@')[0] === WORKFLOW_PATH
    ? run
    : null
}

const named = async (name, request) =>
  (await request(`actions/artifacts?per_page=100&name=${name}`)).artifacts.filter(
    (artifact) => artifact.name === name && !artifact.expired
  )

/** Find a finished build of the same source and recipe, or null to build here. */
export async function findReusableBuild(buildKey, env, request, now = Date.now()) {
  if (!buildKey) {
    return null
  }
  for (const artifact of await named(`e2e-build-${buildKey}`, request)) {
    if (
      !/^sha256:[a-f0-9]{64}$/.test(artifact.digest ?? '') ||
      !(Date.parse(artifact.expires_at) > now + REUSE_MARGIN_MS)
    ) {
      continue
    }
    const run = await trustedRun(artifact, env, request)
    if (!run) {
      continue
    }
    const { jobs } = await request(`actions/runs/${run.id}/jobs?per_page=100`)
    if (jobs.some((job) => job.name === BUILD_JOB && job.conclusion === 'success')) {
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
    if (!earlier || String(artifact.workflow_run?.id) === env.GITHUB_RUN_ID) {
      continue
    }
    const run = await trustedRun(artifact, env, request)
    if (run && (run.status !== 'completed' || run.conclusion === 'success')) {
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
    const [sourceSha, record] = args
    const plan = planE2eRequest(env, {
      sourceSha,
      workflowBytes: readFileSync(WORKFLOW_PATH),
      timings: readTimingBaseline('e2e').timings
    })
    let parallel = FULL_SUITE_SHARDS
    if (env.TEST_FILES_JSON === '' && plan.build_key) {
      try {
        parallel = fullSuiteParallelism((await measureLinuxRunnerShare({ env })).slots)
      } catch (error) {
        parallel = fullSuiteParallelism(FULL_SUITE_SHARDS)
        console.log(`Runner demand unavailable; using ${parallel} shards at once. ${error}`)
      }
    }
    publish({ ...plan, max_parallel: parallel }, env)
    mkdirSync(dirname(record), { recursive: true })
    writeFileSync(record, `${JSON.stringify({ ...plan, max_parallel: parallel }, null, 2)}\n`)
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
        `Reused the verified build of this source from ${runUrl(env, build.runId)}.\n`
      )
    }
  } else {
    throw new Error('Usage: ci-e2e-request.mjs plan|claim|find-build ...')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2))
}
