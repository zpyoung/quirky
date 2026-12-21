const MAX_AGE_MS = 24 * 60 * 60 * 1000
const PAGE = 100
const RECORD_STEP = 'Record shadow macOS evidence'
const KEEP_STEP = 'Keep shadow macOS evidence'

const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0

/** A job can succeed with its tests skipped, so every step the evidence brackets must have passed. */
function ranTests(steps) {
  if (!Array.isArray(steps)) {
    return false
  }
  const record = steps.findIndex(({ name }) => name === RECORD_STEP)
  const keep = steps.findIndex(({ name }) => name === KEEP_STEP)
  return (
    record !== -1 &&
    keep > record + 1 &&
    steps
      .slice(record, keep + 1)
      .every(({ status, conclusion }) => status === 'completed' && conclusion === 'success')
  )
}

/** A truncated listing could hide a newer failure or a second match, so it proves nothing. */
function complete(data, key) {
  const items = data?.[key]
  if (!Array.isArray(items) || data.total_count !== items.length) {
    throw new Error(`Incomplete ${key} listing`)
  }
  return items
}

async function lookUp({ github, context, job, jobName, now }) {
  const repositoryId = context.payload.repository?.id
  const pull = context.payload.pull_request
  if (
    context.eventName !== 'pull_request' ||
    !repositoryId ||
    pull?.head?.repo?.id !== repositoryId ||
    !job ||
    !jobName
  ) {
    return null
  }
  const { actions } = github.rest
  const { data: current } = await actions.getWorkflowRun({
    ...context.repo,
    run_id: context.runId
  })
  // a rerun's earlier attempt is the latest outcome and is never proof
  if (current.run_attempt !== 1 || !current.workflow_id) {
    return null
  }
  const { data: listed } = await actions.listWorkflowRuns({
    ...context.repo,
    workflow_id: current.workflow_id,
    branch: pull.head.ref,
    event: 'pull_request',
    per_page: PAGE
  })
  // by latest attempt start, so a rerun of an older run can overshadow a newer success
  const [run] = complete(listed, 'workflow_runs')
    .filter(
      (candidate) =>
        candidate.id < context.runId &&
        candidate.workflow_id === current.workflow_id &&
        candidate.event === 'pull_request' &&
        candidate.head_branch === pull.head.ref &&
        candidate.repository?.id === repositoryId &&
        candidate.head_repository?.id === repositoryId
    )
    .sort((a, b) => Date.parse(b.run_started_at) - Date.parse(a.run_started_at))
  // checked after selection: filtering on outcome would revive an overshadowed success
  if (
    !isPositiveInteger(run?.id) ||
    !isPositiveInteger(run.run_attempt) ||
    !run.head_sha ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    !run.pull_requests?.some(({ number }) => number === pull.number)
  ) {
    return null
  }
  const attempt = run.run_attempt
  const { data: attemptJobs } = await actions.listJobsForWorkflowRunAttempt({
    ...context.repo,
    run_id: run.id,
    attempt_number: attempt,
    per_page: PAGE
  })
  const named = complete(attemptJobs, 'jobs').filter(({ name }) => name === jobName)
  const [proof] = named
  const completed = Date.parse(proof?.completed_at)
  if (
    named.length !== 1 ||
    proof.run_attempt !== attempt ||
    proof.head_sha !== run.head_sha ||
    proof.status !== 'completed' ||
    proof.conclusion !== 'success' ||
    !ranTests(proof.steps) ||
    !(completed <= now && now - completed <= MAX_AGE_MS)
  ) {
    return null
  }
  const name = `ci-macos-evidence-${job}-${attempt}`
  const { data: uploaded } = await actions.listWorkflowRunArtifacts({
    ...context.repo,
    run_id: run.id,
    name,
    per_page: PAGE
  })
  const artifacts = complete(uploaded, 'artifacts')
  const [artifact] = artifacts
  const origin = artifact?.workflow_run
  if (
    artifacts.length !== 1 ||
    artifact.name !== name ||
    artifact.expired !== false ||
    !isPositiveInteger(artifact.id) ||
    origin?.id !== run.id ||
    origin.repository_id !== repositoryId ||
    origin.head_repository_id !== repositoryId ||
    origin.head_sha !== run.head_sha
  ) {
    return null
  }
  return {
    artifactId: artifact.id,
    runId: run.id,
    attempt,
    completedAt: proof.completed_at,
    headSha: run.head_sha
  }
}

/**
 * Locates the evidence artifact of the latest earlier run of this workflow on this pull request,
 * only when that job really ran its tests and succeeded within the last 24 hours. `headSha` is the pull request head
 * that run tested, not its merge commit. Resolves null whenever that cannot be established,
 * including on API errors; it never throws.
 */
export async function findPrevious(options) {
  try {
    return await lookUp(options)
  } catch {
    return null
  }
}
