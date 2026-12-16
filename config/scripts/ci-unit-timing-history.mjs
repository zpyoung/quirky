import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { reviewUnitSelection } from './ci-unit-selection-review.mjs'
import {
  importUnitTimingReports,
  isUnitTimingFile,
  UNIT_TIMING_METRIC,
  UNIT_TIMING_RUN_FIELDS,
  UNIT_TIMING_RUNTIME_FIELDS
} from './ci-unit-timing-import.mjs'

const VERSION = 1
const MAX_SAMPLES = 5
const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
const WORKFLOW = 'unit-plan.yml'
const RUN_FIELDS = [...UNIT_TIMING_RUN_FIELDS, 'createdAt']
const artifactKinds = {
  history: { stem: 'unit-timing-history', maxBytes: 16 * 1024 * 1024 },
  weights: { stem: 'unit-weights', maxBytes: 4 * 1024 * 1024 }
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const safeId = (value) => Number.isSafeInteger(value) && value > 0
const id = /^[1-9]\d*$/
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const matches = (fields, data, expected) =>
  fields.every((field) => data?.[field] === expected[field])
const fresh = (time, now) => time >= now - MAX_AGE_MS && time <= now

const timestamp = (value) =>
  typeof value === 'string' && value.endsWith('Z') ? Date.parse(value) : Number.NaN
const runTime = (run) => timestamp(run?.createdAt)

function hasRunIdentity(run) {
  return (
    [run?.runId, run?.runAttempt, run?.sourceSha].every((value) => typeof value === 'string') &&
    id.test(run.runId) &&
    id.test(run.runAttempt) &&
    sha.test(run.sourceSha)
  )
}

function workflowRunIdentity(run, repositoryId) {
  if (
    !safeId(repositoryId) ||
    run?.repository?.id !== repositoryId ||
    run.head_repository?.id !== repositoryId ||
    run.path !== `.github/workflows/${WORKFLOW}` ||
    !safeId(run.id) ||
    !safeId(run.run_attempt)
  ) {
    return null
  }
  const identity = {
    runId: String(run.id),
    runAttempt: String(run.run_attempt),
    sourceSha: run.head_sha,
    createdAt: run.created_at
  }
  return hasRunIdentity(identity) ? identity : null
}

export function refreshRunIdentity(run, repositoryId, env, now = Date.now()) {
  const current = workflowRunIdentity(run, repositoryId)
  if (
    !fresh(runTime(current), now) ||
    !matches(UNIT_TIMING_RUN_FIELDS, current, {
      runId: env.GITHUB_RUN_ID,
      runAttempt: env.GITHUB_RUN_ATTEMPT,
      sourceSha: env.GITHUB_SHA
    }) ||
    run.event !== env.GITHUB_EVENT_NAME ||
    !['schedule', 'workflow_dispatch'].includes(run.event) ||
    (run.event === 'schedule' &&
      (env.GITHUB_REF !== 'refs/heads/main' || run.head_branch !== 'main'))
  ) {
    throw new Error('Timing refresh must match this scheduled main run or manual rehearsal')
  }
  return current
}

export const unitTimingArtifactFile = (kind) => `${artifactKinds[kind].stem}.json`
export const unitTimingArtifactName = (kind, attempt) =>
  `${artifactKinds[kind].stem}-v${VERSION}-attempt-${attempt}`

export async function findUnitTimingArtifact(
  actions,
  repo,
  repositoryId,
  kind,
  { current, now = Date.now() } = {}
) {
  const { data } = await actions.listWorkflowRuns({
    ...repo,
    workflow_id: WORKFLOW,
    branch: 'main',
    event: 'schedule',
    status: 'success',
    per_page: MAX_SAMPLES
  })
  const before = current ? runTime(current) : Infinity
  const candidates = []
  for (const run of data.workflow_runs) {
    if (
      run.event !== 'schedule' ||
      run.head_branch !== 'main' ||
      run.status !== 'completed' ||
      run.conclusion !== 'success'
    ) {
      continue
    }
    const identity = workflowRunIdentity(run, repositoryId)
    const time = runTime(identity)
    if (fresh(time, now) && time < before && identity.runId !== current?.runId) {
      candidates.push({ identity, time })
    }
  }
  candidates.sort((a, b) => b.time - a.time)
  for (const { identity } of candidates) {
    const name = unitTimingArtifactName(kind, identity.runAttempt)
    const {
      data: { artifacts }
    } = await actions.listWorkflowRunArtifacts({
      ...repo,
      run_id: Number(identity.runId),
      name,
      per_page: 2
    })
    const matching = artifacts.filter((artifact) => artifact.name === name)
    if (matching.length !== 1) {
      continue
    }
    const [artifact] = matching
    const origin = artifact.workflow_run
    if (
      artifact.expired === false &&
      safeId(artifact.id) &&
      safeId(artifact.size_in_bytes) &&
      artifact.size_in_bytes <= artifactKinds[kind].maxBytes &&
      /^sha256:[a-f0-9]{64}$/.test(artifact.digest) &&
      (!origin ||
        (String(origin.id) === identity.runId &&
          origin.repository_id === repositoryId &&
          origin.head_repository_id === repositoryId &&
          origin.head_branch === 'main' &&
          origin.head_sha === identity.sourceSha))
    ) {
      return { artifactId: artifact.id, run: identity }
    }
  }
  return null
}

export function unitTimingRuntime(nodeVersion, arch) {
  const { devDependencies } = readJson(new URL('../../package.json', import.meta.url))
  return {
    nodeVersion,
    bunVersion: readFileSync(new URL('../.bun-version', import.meta.url), 'utf8').trim(),
    vitestVersion: devDependencies.vitest,
    platform: 'linux',
    arch
  }
}

function validTimings(timings, validDuration) {
  if (!timings || typeof timings !== 'object' || Array.isArray(timings)) {
    return false
  }
  let files = 0
  for (const file in timings) {
    if (
      !Object.hasOwn(timings, file) ||
      !isUnitTimingFile(file) ||
      !validDuration(timings[file]) ||
      timings[file] <= 0
    ) {
      return false
    }
    files++
  }
  return files > 0
}

function validArtifact(data, kind, anchor, runtime, now) {
  const anchorTime = runTime(anchor)
  if (
    data?.version !== VERSION ||
    data.metric !== UNIT_TIMING_METRIC ||
    !UNIT_TIMING_RUNTIME_FIELDS.every((field) => data[field] && data[field] === runtime[field]) ||
    !hasRunIdentity(anchor) ||
    !fresh(anchorTime, now)
  ) {
    return false
  }
  if (kind === 'weights') {
    const oldest = timestamp(data.oldestSampleAt)
    return (
      matches(RUN_FIELDS, data, anchor) &&
      fresh(oldest, now) &&
      (data.sampleCount === 1 ? oldest === anchorTime : oldest < anchorTime) &&
      data.overheadMs === 0 &&
      safeId(data.sampleCount) &&
      data.sampleCount <= MAX_SAMPLES &&
      validTimings(data.timings, Number.isFinite)
    )
  }
  if (
    !Array.isArray(data.runs) ||
    data.runs.length < 1 ||
    data.runs.length > MAX_SAMPLES ||
    !matches(RUN_FIELDS, data.runs[0], anchor)
  ) {
    return false
  }
  const ids = new Set()
  let previous = Infinity
  for (const run of data.runs) {
    const time = runTime(run)
    if (
      !hasRunIdentity(run) ||
      !(time < previous) ||
      ids.has(run.runId) ||
      !validTimings(run.timings, Number.isSafeInteger)
    ) {
      return false
    }
    ids.add(run.runId)
    previous = time
  }
  return true
}

export function readUnitTimingArtifact(directory, kind, anchor, runtime, now = Date.now()) {
  const path = join(directory, unitTimingArtifactFile(kind))
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > artifactKinds[kind].maxBytes) {
    throw new Error('Invalid unit timing artifact file')
  }
  const bytes = readFileSync(path)
  const data = JSON.parse(bytes.toString('utf8'))
  if (!validArtifact(data, kind, anchor, runtime, now)) {
    return null
  }
  return { bytes, data }
}

function readShardRecords(directory, run, runtime) {
  if (!existsSync(directory)) {
    return []
  }
  const entries = readdirSync(directory, { withFileTypes: true })
  // The download action extracts a single match directly into the destination.
  if (entries.some((entry) => entry.isFile() && entry.name.startsWith('unit-'))) {
    if (entries.some((entry) => entry.isDirectory())) {
      throw new Error('Mixed flat and directory unit timing evidence')
    }
    return [readShardRecord(directory)]
  }
  return entries.map((entry) => {
    if (!entry.isDirectory()) {
      throw new Error('Unexpected file in reference unit timing evidence')
    }
    const record = readShardRecord(join(directory, entry.name))
    const { index } = record.timing.shard ?? {}
    if (
      entry.name !==
      `reference-unit-shard-node-${runtime.nodeVersion}-${index}-attempt-${run.runAttempt}`
    ) {
      throw new Error('Unit timing artifact name differs from its shard, attempt or runtime')
    }
    return record
  })
}

function readShardRecord(directory) {
  const timing = readJson(join(directory, 'unit-timings.json'))
  const assignment = readJson(join(directory, 'unit-assignment.json'))
  const discovery = readJson(join(directory, 'unit-discovery.json'))
  if (!timing || !discovery || !assignment?.planSha256) {
    throw new Error(
      'A pinned full unit plan and current shard evidence are required for timing refresh'
    )
  }
  return {
    timing,
    assignment,
    discovery,
    planBytes: readFileSync(join(directory, 'unit-selection.json'), 'utf8')
  }
}

export function readNightlyUnitTimingRun(directory, run, runtime) {
  const records = readShardRecords(directory, run, runtime)
  const imported = importUnitTimingReports(
    records.map(({ timing }) => timing),
    {
      expected: { ...run, ...runtime, selectionMode: 'full' },
      allowIncomplete: run.runAttempt !== '1'
    }
  )
  if (records.length === 0) {
    return null
  }
  const [review, extra] = reviewUnitSelection(records, { expected: run })
  if (extra || review?.mode !== 'full' || !(imported ? review.completeFullRun : review.partial)) {
    throw new Error('Unit timing shards do not match the full plan, discovery and assignment')
  }
  return imported ? { ...run, timings: imported.timings } : null
}

export function refreshUnitTimingHistory(current, previous, runtime, now = Date.now()) {
  const time = runTime(current)
  if (
    !hasRunIdentity(current) ||
    !fresh(time, now) ||
    !validTimings(current.timings, Number.isSafeInteger)
  ) {
    throw new Error('Cannot refresh from stale or invalid unit timing evidence')
  }
  const runs = [current]
  for (const run of previous?.runs ?? []) {
    if (runs.length === MAX_SAMPLES) {
      break
    }
    const priorTime = runTime(run)
    if (fresh(priorTime, now) && priorTime < time && run.runId !== current.runId) {
      runs.push(run)
    }
  }
  const common = { version: VERSION, metric: UNIT_TIMING_METRIC, ...runtime }
  const timings = Object.create(null)
  // Only weight files still present in the latest full discovery, and never zero-fill a missing sample.
  for (const file of Object.keys(current.timings)) {
    const samples = []
    for (const run of runs) {
      if (Object.hasOwn(run.timings, file)) {
        samples.push(run.timings[file])
      }
    }
    samples.sort((a, b) => a - b)
    const mid = Math.floor(samples.length / 2)
    timings[file] = samples.length % 2 ? samples[mid] : samples[mid - 1] / 2 + samples[mid] / 2
  }
  const { runId, runAttempt, sourceSha, createdAt } = current
  return {
    history: { ...common, runs },
    weights: {
      ...common,
      runId,
      runAttempt,
      sourceSha,
      createdAt,
      oldestSampleAt: runs.at(-1).createdAt,
      overheadMs: 0,
      sampleCount: runs.length,
      timings
    }
  }
}
