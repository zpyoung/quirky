import { ghExecFileAsync } from '../git/command-runner/gh-exec-file'
import { glabExecFileAsync } from '../git/command-runner/glab-exec-file'
import type { CiGateSpec } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { formatOutputTail } from './pipeline-gate-git'
import { pushBranch } from './scoped-worker-git'

const DEFAULT_POLL_INTERVAL_MS = 10_000
const DISPATCH_CLOCK_SKEW_MS = 60_000
const ERROR_TAIL_CHARS = 800
const GITLAB_IN_FLIGHT_STATUSES = new Set([
  'created',
  'waiting_for_resource',
  'preparing',
  'pending',
  'running',
  'scheduled'
])

export type CiGateOutcome = {
  result: 'passed' | 'failed' | 'check-error'
  runUrl: string | null
  outputTail: string | null
}

type CliExec = (
  args: string[],
  options: { cwd: string; timeout?: number }
) => Promise<{ stdout: string; stderr: string }>

export type CiGateDeps = {
  pushBranch: (repoPath: string, remote: string, branch: string) => Promise<void>
  ghExec: CliExec
  glabExec: CliExec
}

export type DispatchCiRunInput = {
  repoPath: string
  remote: string
  branch: string
  head: string
  ci: CiGateSpec
  timeoutSeconds: number
  pollIntervalMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Schedules `onFire` after `ms` and returns a canceller; bounds every external call. */
  startTimer?: (ms: number, onFire: () => void) => () => void
}

type RunObservation = { done: false; url: string | null } | { done: true; outcome: CiGateOutcome }

type GateClock = {
  now: () => number
  startTimer: (ms: number, onFire: () => void) => () => void
  deadlineMs: number
  timeoutSeconds: number
}

type RunIdentity = { clock: GateClock; baseline: ReadonlySet<number>; notBeforeMs: number }

class DeadlineExceededError extends Error {}

const defaultDeps: CiGateDeps = {
  pushBranch,
  ghExec: ghExecFileAsync,
  glabExec: glabExecFileAsync
}

function defaultStartTimer(ms: number, onFire: () => void): () => void {
  const handle = setTimeout(onFire, ms)
  return () => clearTimeout(handle)
}

/** Runs `run` with the time left to the gate deadline, rejecting if it does not settle in time. */
async function withinDeadline<T>(
  clock: GateClock,
  what: string,
  run: (remainingMs: number) => Promise<T>
): Promise<T> {
  const remainingMs = clock.deadlineMs - clock.now()
  const exceeded = () =>
    new DeadlineExceededError(`${what} did not finish before the ${clock.timeoutSeconds}s deadline`)
  if (remainingMs <= 0) {
    throw exceeded()
  }
  let cancel = () => {}
  const expired = new Promise<never>((_, reject) => {
    cancel = clock.startTimer(remainingMs, () => reject(exceeded()))
  })
  try {
    return await Promise.race([run(remainingMs), expired])
  } finally {
    cancel()
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function errorTail(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return formatOutputTail(message) ?? message.slice(-ERROR_TAIL_CHARS)
}

function checkError(runUrl: string | null, outputTail: string): CiGateOutcome {
  return { result: 'check-error', runUrl, outputTail }
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' ? value : null
}

function createdAtMs(record: Record<string, unknown>, key: string): number {
  const raw = stringField(record, key)
  return raw === null ? Number.NaN : Date.parse(raw)
}

function githubConclusion(conclusion: string | null, url: string | null): CiGateOutcome {
  if (conclusion === 'success') {
    return { result: 'passed', runUrl: url, outputTail: null }
  }
  if (conclusion === 'failure') {
    return { result: 'failed', runUrl: url, outputTail: 'CI workflow run concluded: failure.' }
  }
  return checkError(url, `CI workflow run concluded: ${conclusion ?? 'unknown'}.`)
}

async function listGithubRuns(
  input: DispatchCiRunInput,
  deps: CiGateDeps,
  clock: GateClock
): Promise<Record<string, unknown>[]> {
  const { stdout } = await withinDeadline(clock, 'Listing CI runs', (timeout) =>
    deps.ghExec(
      [
        'run',
        'list',
        '--workflow',
        input.ci.workflow,
        '--branch',
        input.branch,
        '--event',
        'workflow_dispatch',
        '--json',
        'databaseId,headSha,createdAt,status,conclusion,url,event',
        '--limit',
        '20'
      ],
      { cwd: input.repoPath, timeout }
    )
  )
  const parsed: unknown = JSON.parse(stdout)
  if (!Array.isArray(parsed)) {
    throw new Error('gh run list did not return a JSON array')
  }
  return parsed.filter(isRecord)
}

async function getGitlabPipeline(
  input: DispatchCiRunInput,
  deps: CiGateDeps,
  clock: GateClock
): Promise<Record<string, unknown>> {
  const { stdout } = await withinDeadline(clock, 'Fetching the CI pipeline', (timeout) =>
    deps.glabExec(['ci', 'get', '--branch', input.branch, '-F', 'json'], {
      cwd: input.repoPath,
      timeout
    })
  )
  const pipeline: unknown = JSON.parse(stdout)
  if (!isRecord(pipeline)) {
    throw new Error('glab ci get did not return a JSON object')
  }
  return pipeline
}

/** Ids of the runs that already exist for this workflow and branch, so none can be mistaken for ours. */
async function snapshotExistingRunIds(
  input: DispatchCiRunInput,
  deps: CiGateDeps,
  clock: GateClock
): Promise<Set<number>> {
  if (input.ci.provider === 'github') {
    const runs = await listGithubRuns(input, deps, clock)
    return new Set(
      runs.flatMap((run) => (typeof run.databaseId === 'number' ? [run.databaseId] : []))
    )
  }
  const pipeline = await getGitlabPipeline(input, deps, clock)
  if (typeof pipeline.id !== 'number') {
    throw new Error('glab ci get returned a pipeline without a numeric id')
  }
  return new Set([pipeline.id])
}

function isNewRun(
  run: Record<string, unknown>,
  idKey: string,
  createdKey: string,
  identity: RunIdentity
): boolean {
  const id = run[idKey]
  return (
    typeof id === 'number' &&
    !identity.baseline.has(id) &&
    createdAtMs(run, createdKey) >= identity.notBeforeMs
  )
}

async function observeGithubRun(
  input: DispatchCiRunInput,
  deps: CiGateDeps,
  identity: RunIdentity
): Promise<RunObservation | null> {
  const runs = await listGithubRuns(input, deps, identity.clock)
  let newest: Record<string, unknown> | null = null
  for (const run of runs) {
    if (
      run.headSha !== input.head ||
      run.event !== 'workflow_dispatch' ||
      !isNewRun(run, 'databaseId', 'createdAt', identity)
    ) {
      continue
    }
    if (!newest || createdAtMs(run, 'createdAt') > createdAtMs(newest, 'createdAt')) {
      newest = run
    }
  }
  if (!newest) {
    return null
  }
  const url = stringField(newest, 'url')
  if (newest.status !== 'completed') {
    return { done: false, url }
  }
  return { done: true, outcome: githubConclusion(stringField(newest, 'conclusion'), url) }
}

async function observeGitlabPipeline(
  input: DispatchCiRunInput,
  deps: CiGateDeps,
  identity: RunIdentity
): Promise<RunObservation | null> {
  const pipeline = await getGitlabPipeline(input, deps, identity.clock)
  if (pipeline.sha !== input.head || !isNewRun(pipeline, 'id', 'created_at', identity)) {
    return null
  }
  const url = stringField(pipeline, 'web_url')
  const status = stringField(pipeline, 'status')
  if (status !== null && GITLAB_IN_FLIGHT_STATUSES.has(status)) {
    return { done: false, url }
  }
  if (status === 'success') {
    return { done: true, outcome: { result: 'passed', runUrl: url, outputTail: null } }
  }
  const outputTail = `CI pipeline finished: ${status ?? 'unknown'}.`
  return {
    done: true,
    outcome:
      status === 'failed'
        ? { result: 'failed', runUrl: url, outputTail }
        : checkError(url, outputTail)
  }
}

async function startRun(
  input: DispatchCiRunInput,
  deps: CiGateDeps,
  timeout: number
): Promise<void> {
  const { ci, branch, repoPath } = input
  if (ci.provider === 'github') {
    const fields = Object.entries(ci.inputs).flatMap(([key, value]) => ['-f', `${key}=${value}`])
    await deps.ghExec(['workflow', 'run', ci.workflow, '--ref', branch, ...fields], {
      cwd: repoPath,
      timeout
    })
    return
  }
  const variables = Object.entries(ci.inputs).flatMap(([key, value]) => [
    '--variables',
    `${key}:${value}`
  ])
  await deps.glabExec(['ci', 'run', '--branch', branch, ...variables], { cwd: repoPath, timeout })
}

/**
 * Pushes the branch, triggers the CI workflow and waits for the run this dispatch created on exactly
 * `head`. A run is ours only if it did not exist before the dispatch; runs for any other commit are
 * never accepted. Every external call is bounded by the deadline, and every non-conclusive end state
 * is `check-error`, not `failed`.
 */
export async function dispatchCiRun(
  input: DispatchCiRunInput,
  deps: CiGateDeps = defaultDeps
): Promise<CiGateOutcome> {
  const now = input.now ?? Date.now
  const sleep =
    input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const clock: GateClock = {
    now,
    startTimer: input.startTimer ?? defaultStartTimer,
    deadlineMs: now() + input.timeoutSeconds * 1000,
    timeoutSeconds: input.timeoutSeconds
  }

  try {
    await withinDeadline(clock, 'The push', () =>
      deps.pushBranch(input.repoPath, input.remote, input.branch)
    )
  } catch (error) {
    return checkError(
      null,
      `Pushing ${input.branch} to ${input.remote} failed: ${errorTail(error)}`
    )
  }
  const listedAtMs = now()
  let baseline: Set<number>
  try {
    baseline = await snapshotExistingRunIds(input, deps, clock)
  } catch (error) {
    return checkError(null, `Listing existing CI runs before dispatch failed: ${errorTail(error)}`)
  }
  try {
    await withinDeadline(clock, 'The dispatch', (timeout) => startRun(input, deps, timeout))
  } catch (error) {
    return checkError(null, `Dispatching the CI run failed: ${errorTail(error)}`)
  }

  const identity: RunIdentity = {
    clock,
    baseline,
    notBeforeMs: listedAtMs - DISPATCH_CLOCK_SKEW_MS
  }
  const observe = input.ci.provider === 'github' ? observeGithubRun : observeGitlabPipeline
  let lastUrl: string | null = null
  let lastError: string | null = null
  for (;;) {
    try {
      const observation = await observe(input, deps, identity)
      if (observation?.done) {
        return observation.outcome
      }
      lastUrl = observation?.url ?? lastUrl
    } catch (error) {
      lastError = errorTail(error)
      if (error instanceof DeadlineExceededError) {
        break
      }
    }
    const remainingMs = clock.deadlineMs - now()
    if (remainingMs <= 0) {
      break
    }
    await sleep(Math.min(pollIntervalMs, remainingMs))
    if (clock.deadlineMs - now() <= 0) {
      break
    }
  }
  const suffix = lastError ? ` Last polling error: ${lastError}` : ''
  return checkError(
    lastUrl,
    `Timed out after ${input.timeoutSeconds}s waiting for a CI run on ${input.head}.${suffix}`
  )
}
