import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { runProcessSync } from '@quirky/process-host'
import { collectUnitDependencyGraph } from './ci-unit-dependency-graph.mjs'
import { discoverUnitFiles } from './ci-unit-files.mjs'
import { isWorkflowPath } from './ci-unit-files-workflow-contracts.mjs'
import { findVitestPoolFiles } from './vitest-pool-files.mjs'
import { unitPlanDigest } from './ci-unit-plan-evidence.mjs'
import { resolveFullShardCount } from './ci-unit-fanout.mjs'
import { planUnitSelection } from './ci-unit-selection.mjs'
import { isDocsOnlyPath } from './pr-code-change-scope.mjs'
import {
  integrationFiles,
  rankFilesByDuration,
  readTimingBaseline,
  writeAssignment
} from './ci-shard-assignment.mjs'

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

function isRepositoryPath(file) {
  return (
    typeof file === 'string' &&
    !/[\\:]/.test(file) &&
    !file.includes('\0') &&
    !file.split('/').some((part) => ['', '.', '..'].includes(part))
  )
}

function readPrRoutingPlan(path, base, source) {
  if (!path) {
    throw new Error('PR unit planning requires routing evidence')
  }
  const plan = JSON.parse(readFileSync(path, 'utf8'))
  if (
    plan?.base !== base ||
    plan.source !== source ||
    !Array.isArray(plan.files) ||
    !plan.files.length ||
    !plan.files.every(isRepositoryPath) ||
    new Set(plan.files).size !== plan.files.length ||
    typeof plan.full !== 'boolean' ||
    plan.workflow_contracts !== plan.files.some(isWorkflowPath) ||
    !Array.isArray(plan.isolated) ||
    new Set(plan.isolated).size !== plan.isolated.length ||
    plan.isolated.some((file) => !plan.files.includes(file)) ||
    (plan.owned !== undefined &&
      (!Array.isArray(plan.owned) ||
        new Set(plan.owned).size !== plan.owned.length ||
        plan.owned.some(
          (file) =>
            typeof file !== 'string' ||
            !/^(?:mobile|plugins)\//.test(file) ||
            !plan.files.includes(file) ||
            plan.isolated.includes(file)
        ))) ||
    ['security', 'destructive', 'remote'].some(
      (risk) => plan[risk] !== undefined && typeof plan[risk] !== 'boolean'
    )
  ) {
    throw new Error('Invalid PR unit routing evidence for this checkout')
  }
  return plan
}

// Only the dedicated integrations require a base-side import pass. Resolve their
// old imports against checkout paths and changed paths removed on the merge side.
function oldIntegrationSources(base, files) {
  const tracked = [...integrationFiles].filter((file) => files.includes(file))
  if (!tracked.length) {
    return new Map()
  }
  const old = git(['ls-tree', '-r', '--name-only', '-z', base, '--', ...tracked]).stdout
  const sources = new Map()
  for (const file of old.split('\0').filter(Boolean)) {
    sources.set(file, git(['show', `${base}:${file}`], { maxOutputBytes: 2 * 1024 * 1024 }).stdout)
  }
  return sources
}

function changedSourcePaths(baseSha, sourceSha) {
  // Keep both sides of renames, including workflow files absent from the current checkout.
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
    return { changed: [] }
  }
  if (!diff.endsWith('\0')) {
    throw new Error('Incomplete Git diff evidence')
  }
  const fields = diff.slice(0, -1).split('\0')
  const changed = []
  let unavailableReason
  for (let index = 0; index < fields.length; index += 2) {
    const header =
      /^:(000000|100644|100755) (000000|100644|100755) [a-f0-9]+ [a-f0-9]+ ([AMD])$/.exec(
        fields[index]
      )
    const file = fields[index + 1]
    if (!isRepositoryPath(file)) {
      throw new Error('Invalid Git diff path evidence')
    }
    if (
      !header ||
      (header[1] === '000000') !== (header[3] === 'A') ||
      (header[2] === '000000') !== (header[3] === 'D') ||
      (header[3] === 'D' && !isWorkflowPath(file) && !isDocsOnlyPath(file))
    ) {
      unavailableReason = 'Deleted, renamed or non-regular input changed'
    }
    changed.push(file)
  }
  return { changed, unavailableReason }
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
    mode: env.QUIRKY_UNIT_SELECTION_MODE || (ready || reference ? 'selected' : 'full'),
    fullShardCount: fanout.count
  }
  let baseSha = null
  if (pullRequest || env.QUIRKY_PR_PLAN) {
    if (
      !pullRequest ||
      !/^refs\/pull\/\d+\/merge$/.test(env.GITHUB_REF) ||
      env.GITHUB_SHA !== sourceSha
    ) {
      throw new Error('PR unit planning requires the exact merge checkout')
    }
    commitSha('HEAD^2')
    baseSha = commitSha('HEAD^1')
    const routing = readPrRoutingPlan(env.QUIRKY_PR_PLAN, baseSha, sourceSha)
    request.changed = routing.files
    request.options = routing
    if (routing.full) {
      request.unavailableReason = 'PR routing requires full unit coverage'
    }
  } else if (reference) {
    try {
      if (env.GITHUB_SHA !== sourceSha) {
        throw new Error('Checkout does not match the workflow source SHA')
      }
      const base = env.QUIRKY_UNIT_SELECTION_BASE_SHA
      if (!COMMIT_SHA.test(base) || base === sourceSha) {
        throw new Error('Reference requires a distinct ancestor commit SHA')
      }
      git(['merge-base', '--is-ancestor', base, sourceSha])
      baseSha = base
      Object.assign(request, changedSourcePaths(baseSha, sourceSha))
    } catch (error) {
      request.unavailableReason = String(error)
    }
  }
  if (baseSha && request.changed.length) {
    request.graph = () =>
      collectUnitDependencyGraph(process.cwd(), {
        baseIntegrationSources: oldIntegrationSources(baseSha, files),
        changed: request.changed,
        dataPaths: [...request.changed.filter(isDocsOnlyPath), ...(request.options?.owned ?? [])]
      })
  }
  const selection = planUnitSelection(request)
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
      `shards=${JSON.stringify(plan.shards)}\nmode=${plan.mode}\nsource_sha=${sourceSha}\nbase_sha=${baseSha ?? ''}\nplan_sha256=${planSha}\nworkflow_contracts=${plan.workflowContracts.length > 0}\n`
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
