import { appendFileSync, globSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { sameUnitFiles, unitPlanDigest, validateUnitPlan } from './ci-unit-plan-evidence.mjs'

const RUN_FIELDS = ['sourceSha', 'runId', 'runAttempt']
// Arch is excluded from grouping: ordinary and integration lanes run on different hosts, so verifyRun checks it per shard lane.
const RUNTIME_FIELDS = ['nodeVersion', 'bunVersion', 'vitestVersion', 'platform']
const runKey = (timing) =>
  JSON.stringify([...RUN_FIELDS, ...RUNTIME_FIELDS].map((field) => timing[field]))

const assignmentKey = ({ algorithm, baselineSha256, selectionMode, planSha256, baseSha, shards }) =>
  JSON.stringify([algorithm, baselineSha256, selectionMode, planSha256, baseSha, shards])

function collectRuns(records, expected) {
  const groups = new Map()
  for (const record of records) {
    const key = runKey(record.timing)
    if (!groups.has(key)) {
      groups.set(key, [])
    }
    groups.get(key).push(record)
  }
  return new Map([...groups].map(([key, group]) => [key, verifyRun(group, expected)]))
}

function verifyRun(group, expected) {
  const { timing: first, assignment, discovery, planBytes } = group[0]
  const { count } = first.shard ?? {}
  const mode = assignment.selectionMode
  const fullFiles = discovery.files
  const assigned = assignment.shards
  const sameRun = (report) => RUN_FIELDS.every((field) => report[field] === first[field])
  let invalid =
    !RUN_FIELDS.every(
      (field) => first[field] && (!expected[field] || first[field] === expected[field])
    ) ||
    !first.nodeVersion ||
    !first.vitestVersion ||
    !first.platform ||
    !first.arch ||
    !/^[a-f0-9]{64}$/.test(assignment.baselineSha256) ||
    !Number.isInteger(count) ||
    count < 1 ||
    group.length > count ||
    !Array.isArray(fullFiles) ||
    !Array.isArray(assigned) ||
    assigned.length !== count ||
    assigned.some((shard) => !Array.isArray(shard?.files) || !shard.files.length)
  let plan
  if (assignment.planSha256) {
    try {
      if (!planBytes || unitPlanDigest(planBytes) !== assignment.planSha256) {
        throw new Error('Unit selection artifact digest differs')
      }
      plan = validateUnitPlan(JSON.parse(planBytes), {
        ...first,
        mode,
        files: fullFiles,
        baseSha: assignment.baseSha,
        baselineSha256: assignment.baselineSha256,
        count
      })
    } catch {
      invalid = true
    }
  } else {
    invalid ||= mode !== 'full' || assignment.baseSha !== null || planBytes !== null
  }
  if (!invalid) {
    invalid = !sameUnitFiles(
      plan?.executionFiles ?? fullFiles,
      assigned.flatMap((shard) => shard.files)
    )
  }

  const results = new Map()
  const seenShards = new Set()
  const archByIndex = {}
  let ordinaryArch
  const plannedAssignment = assignmentKey(assignment)
  for (const record of group) {
    const { timing, assignment: workerAssignment, discovery: workerDiscovery } = record
    const index = timing.shard?.index
    const files = Object.keys(timing.timings ?? {})
    const lane = Number.isInteger(index) ? plan?.shards?.[index - 1]?.lane : undefined
    let laneArchInvalid = false
    if (lane === 'integration') {
      laneArchInvalid = timing.arch !== 'x64'
    } else if (ordinaryArch === undefined) {
      ordinaryArch = timing.arch
    } else if (ordinaryArch !== timing.arch) {
      laneArchInvalid = true
    }
    if (Number.isInteger(index)) {
      archByIndex[index] = timing.arch
    }
    invalid ||=
      !timing.arch ||
      laneArchInvalid ||
      !sameRun(workerAssignment) ||
      !sameRun(workerDiscovery) ||
      !sameUnitFiles(fullFiles, workerDiscovery.files) ||
      assignmentKey(workerAssignment) !== plannedAssignment ||
      (record.planBytes ? unitPlanDigest(record.planBytes) : null) !== assignment.planSha256 ||
      timing.metric !== 'module-duration-v1' ||
      timing.selectionMode !== mode ||
      timing.unhandledErrors !== 0 ||
      !['passed', 'failed'].includes(timing.status) ||
      timing.shard?.count !== count ||
      !Number.isInteger(index) ||
      index < 1 ||
      index > count ||
      seenShards.has(index) ||
      workerAssignment.selectedShard !== index ||
      !sameUnitFiles(assigned?.[index - 1]?.files, files) ||
      !sameUnitFiles(files, Object.keys(timing.results ?? {}))
    seenShards.add(index)
    let hasFailure = false
    for (const file of files) {
      const duration = timing.timings[file]
      const state = timing.results?.[file]
      invalid ||=
        results.has(file) ||
        !Number.isFinite(duration) ||
        duration <= 0 ||
        !['passed', 'failed', 'skipped'].includes(state)
      hasFailure ||= state === 'failed'
      results.set(file, { duration, state })
    }
    invalid ||= (timing.status === 'failed') !== hasFailure
  }
  const complete = !invalid && group.length === count
  const partial = !invalid && group.length < count
  const archValues = new Set(Object.values(archByIndex))
  const homogeneousArch = archValues.size === 1 ? [...archValues][0] : null
  return { first, assignment, plan, fullFiles, results, complete, partial, homogeneousArch }
}

function measuredSelection(results, candidates) {
  const missedFailures = []
  let measuredWorkerMs = 0
  let potentiallyOmittedWorkerMs = 0
  for (const [file, { duration, state }] of results) {
    measuredWorkerMs += duration
    if (!candidates.has(file)) {
      potentiallyOmittedWorkerMs += duration
      if (state === 'failed') {
        missedFailures.push(file)
      }
    }
  }
  return { measuredWorkerMs, potentiallyOmittedWorkerMs, missedFailures: missedFailures.sort() }
}

export function reviewUnitSelection(records, { expected = {}, reference } = {}) {
  const runs = collectRuns(records, expected)
  const references = reference ? collectRuns(reference, expected) : null
  return [...runs].map(([key, run]) => {
    const { first, assignment, plan, fullFiles, results, complete } = run
    const mode = assignment.selectionMode
    const ref = references?.get(key)
    const matchedReference =
      complete &&
      mode === 'selected' &&
      ref?.complete === true &&
      ref.assignment.selectionMode === 'full' &&
      run.homogeneousArch !== null &&
      ref.homogeneousArch === run.homogeneousArch &&
      ref.assignment.baselineSha256 === assignment.baselineSha256 &&
      sameUnitFiles(fullFiles, ref.fullFiles)
    const completeFullRun = (complete && mode !== 'selected') || matchedReference
    const selectionEvaluated = (complete && mode === 'shadow') || matchedReference
    const referenceResults = matchedReference ? ref.results : results
    const candidates = new Set(plan?.candidateFiles ?? fullFiles)
    return {
      sourceSha: first.sourceSha,
      runId: first.runId,
      runAttempt: first.runAttempt,
      nodeVersion: first.nodeVersion,
      mode,
      executionVerified: complete,
      ...(run.partial ? { partial: true } : {}),
      completeFullRun,
      selectionEvaluated,
      matchedReference,
      reason: assignment.selectionReason,
      files: referenceResults.size,
      candidateFiles: candidates.size,
      ...measuredSelection(complete ? referenceResults : [], candidates),
      ...(matchedReference
        ? { selectedWorkerMs: measuredSelection(results, candidates).measuredWorkerMs }
        : {})
    }
  })
}

function loadEvidence(directory) {
  const artifacts = new Set(
    globSync('**/unit-{assignment,discovery,timings,selection}.json', { cwd: directory }).map(
      dirname
    )
  )
  const records = []
  const errors = []
  for (const artifact of artifacts) {
    const read = (suffix) => readFileSync(join(directory, artifact, `unit-${suffix}.json`), 'utf8')
    try {
      const assignment = JSON.parse(read('assignment'))
      const discovery = JSON.parse(read('discovery'))
      const timing = JSON.parse(read('timings'))
      if (!assignment || !discovery || !timing) {
        throw new Error('Invalid shard report')
      }
      records.push({
        assignment,
        discovery,
        timing,
        planBytes: assignment.planSha256 ? read('selection') : null
      })
    } catch {
      errors.push(`Missing or unreadable evidence in ${artifact}`)
    }
  }
  return { records, errors }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [directory, referenceDirectory] = process.argv.slice(2)
  if (!directory) {
    throw new Error(
      'Usage: ci-unit-selection-review.mjs ARTIFACT_DIRECTORY [FULL_REFERENCE_DIRECTORY]'
    )
  }
  const evidence = loadEvidence(directory)
  const reference = referenceDirectory ? loadEvidence(referenceDirectory) : null
  const review = reviewUnitSelection(evidence.records, {
    expected: {
      sourceSha: process.env.QUIRKY_SHARD_SOURCE_SHA || process.env.GITHUB_SHA,
      runId: process.env.GITHUB_RUN_ID,
      runAttempt: process.env.GITHUB_RUN_ATTEMPT
    },
    reference: reference?.records
  })
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'selection-review.json'), `${JSON.stringify(review, null, 2)}\n`)
  const errors = [...evidence.errors, ...(reference?.errors ?? [])]
  const summary = [
    '## Unit selection evidence',
    '',
    ...errors.map((error) => `- ${error}`),
    ...review.map(
      (row) =>
        `- Node ${row.nodeVersion} (${row.mode}): ${row.completeFullRun ? 'complete full reference' : row.executionVerified ? 'verified selected run' : 'incomplete evidence'}; ${row.selectionEvaluated ? 'selection evaluated' : 'not selection-validation evidence'}; ${row.candidateFiles}/${row.files} candidate files; ${row.missedFailures.length} failures outside selection; ${(row.potentiallyOmittedWorkerMs / 60_000).toFixed(1)} potentially omitted worker-minutes. ${row.reason ?? ''}`
    ),
    ...(review.length ? [] : ['- No complete unit selection evidence found.']),
    '',
    'Worker time overlaps across processes; it is not runner time.',
    ''
  ].join('\n')
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary)
  }
  console.log(summary)
  if (
    reference &&
    (errors.length ||
      !review.length ||
      review.length !== new Set(reference.records.map((record) => runKey(record.timing))).size ||
      review.some((row) => !row.matchedReference || row.missedFailures.length))
  ) {
    process.exitCode = 1
  }
}
