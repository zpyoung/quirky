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
  options: { cwd: string }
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
}

type RunObservation = { done: false; url: string | null } | { done: true; outcome: CiGateOutcome }

const defaultDeps: CiGateDeps = {
  pushBranch,
  ghExec: ghExecFileAsync,
  glabExec: glabExecFileAsync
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

async function observeGithubRun(
  input: DispatchCiRunInput,
  deps: CiGateDeps,
  dispatchedAtMs: number
): Promise<RunObservation | null> {
  const { stdout } = await deps.ghExec(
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
      'databaseId,headSha,createdAt,status,conclusion,url',
      '--limit',
      '20'
    ],
    { cwd: input.repoPath }
  )
  const parsed: unknown = JSON.parse(stdout)
  if (!Array.isArray(parsed)) {
    throw new Error('gh run list did not return a JSON array')
  }
  const earliestMs = dispatchedAtMs - DISPATCH_CLOCK_SKEW_MS
  let newest: Record<string, unknown> | null = null
  for (const run of parsed) {
    if (
      !isRecord(run) ||
      run.headSha !== input.head ||
      !(createdAtMs(run, 'createdAt') >= earliestMs)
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
  dispatchedAtMs: number
): Promise<RunObservation | null> {
  const { stdout } = await deps.glabExec(['ci', 'get', '--branch', input.branch, '-F', 'json'], {
    cwd: input.repoPath
  })
  const pipeline: unknown = JSON.parse(stdout)
  if (!isRecord(pipeline) || pipeline.sha !== input.head) {
    return null
  }
  // a pipeline older than this dispatch is a stale result for the same sha
  if (createdAtMs(pipeline, 'created_at') < dispatchedAtMs - DISPATCH_CLOCK_SKEW_MS) {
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

async function startRun(input: DispatchCiRunInput, deps: CiGateDeps): Promise<void> {
  const { ci, branch, repoPath } = input
  if (ci.provider === 'github') {
    const fields = Object.entries(ci.inputs).flatMap(([key, value]) => ['-f', `${key}=${value}`])
    await deps.ghExec(['workflow', 'run', ci.workflow, '--ref', branch, ...fields], {
      cwd: repoPath
    })
    return
  }
  const variables = Object.entries(ci.inputs).flatMap(([key, value]) => [
    '--variables',
    `${key}:${value}`
  ])
  await deps.glabExec(['ci', 'run', '--branch', branch, ...variables], { cwd: repoPath })
}

/**
 * Pushes the branch, triggers the CI workflow and waits for a run on exactly `head`. A run for any
 * other commit is never accepted; every non-conclusive end state is `check-error`, not `failed`.
 */
export async function dispatchCiRun(
  input: DispatchCiRunInput,
  deps: CiGateDeps = defaultDeps
): Promise<CiGateOutcome> {
  const now = input.now ?? Date.now
  const sleep =
    input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
  const deadlineMs = now() + input.timeoutSeconds * 1000

  try {
    await deps.pushBranch(input.repoPath, input.remote, input.branch)
  } catch (error) {
    return checkError(
      null,
      `Pushing ${input.branch} to ${input.remote} failed: ${errorTail(error)}`
    )
  }
  const dispatchedAtMs = now()
  try {
    await startRun(input, deps)
  } catch (error) {
    return checkError(null, `Dispatching the CI run failed: ${errorTail(error)}`)
  }

  const observe = input.ci.provider === 'github' ? observeGithubRun : observeGitlabPipeline
  let lastUrl: string | null = null
  let lastError: string | null = null
  for (;;) {
    try {
      const observation = await observe(input, deps, dispatchedAtMs)
      if (observation?.done) {
        return observation.outcome
      }
      lastUrl = observation?.url ?? lastUrl
    } catch (error) {
      lastError = errorTail(error)
    }
    const remainingMs = deadlineMs - now()
    if (remainingMs <= 0) {
      break
    }
    await sleep(Math.min(pollIntervalMs, remainingMs))
  }
  const suffix = lastError ? ` Last polling error: ${lastError}` : ''
  return checkError(
    lastUrl,
    `Timed out after ${input.timeoutSeconds}s waiting for a CI run on ${input.head}.${suffix}`
  )
}
