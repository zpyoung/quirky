import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { runProcessSync } from '@quirky/process-host'
import { collectUnitDependencyGraph } from './ci-unit-dependency-graph.mjs'
import { discoverUnitFiles } from './ci-unit-files.mjs'
import { findVitestPoolFiles } from './vitest-pool-files.mjs'
import { unitPlanDigest } from './ci-unit-plan-evidence.mjs'
import { resolveFullShardCount } from './ci-unit-fanout.mjs'
import { planUnitSelection } from './ci-unit-selection.mjs'
import { rankFilesByDuration, readTimingBaseline, writeAssignment } from './ci-shard-assignment.mjs'

const COMMIT_SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/

function git(args, options) {
  const result = runProcessSync({ program: 'git', args, ...options })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error(`Git ${args[0]} evidence unavailable`)
  }
  return result
}

function commitSha(revision) {
  const sha = git(['rev-parse', '--verify', `${revision}^{commit}`]).stdout.trim()
  if (!COMMIT_SHA.test(sha)) {
    throw new Error('Invalid checked-out commit evidence')
  }
  return sha
}

function changedSourcePaths(baseSha, sourceSha) {
  // With rename detection off, a rename retains a deletion and cannot become an eligible addition.
  const { stdoutBytes } = git(
    [
      'diff',
      '--raw',
      '--no-abbrev',
      '--no-ext-diff',
      '--no-renames',
      '--ignore-submodules=none',
      '-z',
      baseSha,
      sourceSha,
      '--'
    ],
    { captureStdoutAsBytes: true, maxOutputBytes: 64 * 1024 }
  )
  const diff = new TextDecoder('utf-8', { fatal: true }).decode(stdoutBytes)
  if (!diff) {
    return []
  }
  if (!diff.endsWith('\0')) {
    throw new Error('Incomplete Git diff evidence')
  }
  const fields = diff.slice(0, -1).split('\0')
  const files = []
  for (let index = 0; index < fields.length; index += 2) {
    const header = /^:(000000|100644) (100644) [a-f0-9]+ [a-f0-9]+ ([AM])$/.exec(fields[index])
    const file = fields[index + 1]
    if (
      !header ||
      (header[1] === '000000') !== (header[3] === 'A') ||
      !file ||
      /[\\:\r\n]/.test(file) ||
      file.split('/').some((part) => ['', '.', '..'].includes(part))
    ) {
      throw new Error('Deleted, renamed or non-regular input changed')
    }
    files.push(file)
  }
  return files
}

export function prepareUnitPlan(env = process.env) {
  const sourceSha = commitSha('HEAD')
  const files = discoverUnitFiles()
  if (!files.length) {
    throw new Error('No root unit tests discovered')
  }
  const baseline = readTimingBaseline('unit', env.QUIRKY_UNIT_TIMING_WEIGHTS_PATH)
  const fanout = resolveFullShardCount({
    requested: env.QUIRKY_UNIT_FULL_SHARD_COUNT,
    workMs: rankFilesByDuration(files, baseline.timings, baseline.overheadMs).weighted.reduce(
      (sum, { durationMs }) => sum + durationMs,
      0
    ),
    sharePath: env.QUIRKY_RUNNER_SHARE_PATH
  })
  // Use workflow-provided event metadata; the event payload may be rewritten during background steps.
  const pullRequest = env.GITHUB_EVENT_NAME === 'pull_request'
  const ready = pullRequest && env.QUIRKY_PULL_REQUEST_DRAFT === 'false'
  const reference =
    env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    env.QUIRKY_UNIT_SELECTION_CONTEXT === 'reference' &&
    env.GITHUB_REF?.startsWith('refs/heads/')
  const request = {
    files,
    changed: [],
    graph: collectUnitDependencyGraph,
    timings: baseline.timings,
    overheadMs: baseline.overheadMs,
    event: { pull_request: { draft: !ready } },
    reference,
    mode: env.QUIRKY_UNIT_SELECTION_MODE || (ready ? 'selected' : 'full'),
    fullShardCount: fanout.count
  }
  let baseSha = null
  let selection
  try {
    if ((ready || reference) && (request.mode === 'selected' || request.mode === 'shadow')) {
      if (env.GITHUB_SHA !== sourceSha) {
        throw new Error('Checkout does not match the workflow source SHA')
      }
      if (ready) {
        if (!/^refs\/pull\/\d+\/merge$/.test(env.GITHUB_REF)) {
          throw new Error('No PR merge checkout')
        }
        commitSha('HEAD^2')
        baseSha = commitSha('HEAD^1')
      } else {
        const base = env.QUIRKY_UNIT_SELECTION_BASE_SHA
        if (!COMMIT_SHA.test(base) || base === sourceSha) {
          throw new Error('Reference requires a distinct ancestor commit SHA')
        }
        git(['merge-base', '--is-ancestor', base, sourceSha])
        baseSha = base
      }
      request.changed = changedSourcePaths(baseSha, sourceSha)
    }
    selection = planUnitSelection(request)
  } catch (error) {
    selection = planUnitSelection({ ...request, unavailableReason: String(error) })
  }
  const plan = {
    ...selection,
    fanout,
    poolFiles: findVitestPoolFiles(selection.executionFiles),
    sourceSha,
    runId: env.GITHUB_RUN_ID ?? null,
    runAttempt: env.GITHUB_RUN_ATTEMPT ?? null,
    baseSha,
    baselineSha256: baseline.baselineSha256
  }
  const planSha = unitPlanDigest(writeAssignment('ci-shards/unit-selection.json', plan))
  if (env.GITHUB_OUTPUT) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      `shards=${JSON.stringify(plan.shards)}\nmode=${plan.mode}\nsource_sha=${sourceSha}\nbase_sha=${baseSha ?? ''}\nplan_sha256=${planSha}\n`
    )
  }
  const summary = `Unit selection: **${plan.mode}**; ${plan.candidateFiles.length}/${files.length} candidate files; ${plan.poolFiles.length} pool candidates; ${plan.shards.length} execution shards (width ${fanout.source}${fanout.share ? `, ${fanout.share.slots} free slots` : ''}). ${plan.reason}`
  console.log(summary)
  if (env.GITHUB_STEP_SUMMARY) {
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`)
  }
  return plan
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  prepareUnitPlan()
}
