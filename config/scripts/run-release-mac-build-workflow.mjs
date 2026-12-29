import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const API_VERSION = '2026-03-10'
const BOT_LOGIN = 'github-actions[bot]'
const DEFAULT_TIMEOUT_MINUTES = 205
const DEFAULT_POLL_SECONDS = 30

export function readReleaseMacBuildWorkflowOptions(env = process.env) {
  return {
    apiBaseUrl: env.GITHUB_API_URL ?? 'https://api.github.com',
    pollSeconds: positiveInteger(env.RELEASE_MAC_BUILD_POLL_SECONDS, DEFAULT_POLL_SECONDS),
    ref: required(env.RELEASE_MAC_BUILD_REF, 'RELEASE_MAC_BUILD_REF'),
    candidateSha: required(env.RELEASE_MAC_BUILD_CANDIDATE_SHA, 'RELEASE_MAC_BUILD_CANDIDATE_SHA'),
    javascriptSourceSha: env.RELEASE_MAC_BUILD_JAVASCRIPT_SOURCE_SHA,
    releaseRunId: required(env.GITHUB_RUN_ID, 'GITHUB_RUN_ID'),
    releaseRunAttempt: required(env.GITHUB_RUN_ATTEMPT, 'GITHUB_RUN_ATTEMPT'),
    repo: required(env.GITHUB_REPOSITORY, 'GITHUB_REPOSITORY'),
    tag: required(env.RELEASE_MAC_BUILD_TAG, 'RELEASE_MAC_BUILD_TAG'),
    timeoutMinutes: positiveInteger(env.RELEASE_MAC_BUILD_TIMEOUT_MINUTES, DEFAULT_TIMEOUT_MINUTES),
    token: required(env.GITHUB_TOKEN ?? env.GH_TOKEN, 'GITHUB_TOKEN'),
    workflow: env.RELEASE_MAC_BUILD_WORKFLOW ?? 'release-mac-build.yml'
  }
}

export function createGitHubApiClient({ apiBaseUrl, repo, token }, fetchImpl = fetch) {
  const base = `/repos/${repo}/actions`
  return async (method, path, { body, signal, timeout = 30_000 } = {}) => {
    const timer = AbortSignal.timeout(timeout)
    const response = await fetchImpl(`${apiBaseUrl}${base}${path}`, {
      body: body == null ? undefined : JSON.stringify(body),
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': API_VERSION
      },
      method,
      signal: signal ? AbortSignal.any([signal, timer]) : timer
    })
    const text = await response.text()
    if (!response.ok) {
      const error = new Error(
        `GitHub API ${method} ${path} failed with ${response.status}: ${text}`
      )
      error.status = response.status
      throw error
    }
    return text === '' ? null : JSON.parse(text)
  }
}

function isOwnedMacBuild(run, options) {
  return (
    Number.isSafeInteger(run?.id) &&
    run.id > 0 &&
    run.event === 'workflow_dispatch' &&
    run.path === `.github/workflows/${options.workflow}` &&
    run.display_title === `Mac release build ${options.tag} (${options.releaseRunId})` &&
    run.head_branch === options.ref &&
    /^[a-f0-9]{40}$/.test(run.head_sha ?? '') &&
    run.actor?.login === BOT_LOGIN
  )
}

function matchesDispatch(run, options, id, headSha) {
  return (
    isOwnedMacBuild(run, options) &&
    run.id === id &&
    run.run_attempt === 1 &&
    run.triggering_actor?.login === BOT_LOGIN &&
    (headSha == null || run.head_sha === headSha)
  )
}

async function cancelRun(request, id) {
  try {
    // Cancellation still needs to work when the main request signal has been aborted.
    await request('POST', `/runs/${id}/cancel`, { timeout: 5_000 })
  } catch (error) {
    // It can finish while the cancellation request is in flight.
    if (error.status !== 409) {
      throw error
    }
  }
}

async function readDispatchedRun(request, id, options, signal, pause) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const run = await request('GET', `/runs/${id}`, { signal })
      if (matchesDispatch(run, options, id)) {
        return run
      }
      throw new Error(`Mac release build run ${id} does not match the dispatched workflow.`)
    } catch (error) {
      if (signal?.aborted || attempt >= 6 || (error.status != null && error.status !== 404)) {
        throw error
      }
      // GitHub can 404 or omit input-derived metadata just after accepting a dispatch.
      await pause(5_000)
    }
  }
}

export async function runReleaseMacBuildWorkflow(
  options,
  {
    fetch: fetchImpl,
    now = Date.now,
    signal,
    pause = (ms) => sleep(ms, undefined, { signal })
  } = {}
) {
  if (!/^[a-f0-9]{40}$/.test(options.candidateSha)) {
    throw new Error('The mac release build requires an exact candidate SHA.')
  }
  if (options.javascriptSourceSha && options.javascriptSourceSha !== options.candidateSha) {
    throw new Error('The release JavaScript source does not match the candidate SHA.')
  }
  const request = createGitHubApiClient(options, fetchImpl)
  const workflowPath = `/workflows/${encodeURIComponent(options.workflow)}`
  const prior = await request(
    'GET',
    `${workflowPath}/runs?event=workflow_dispatch&branch=${encodeURIComponent(options.ref)}&per_page=100`,
    { signal }
  )
  for (const run of prior.workflow_runs) {
    if (run.status !== 'completed' && isOwnedMacBuild(run, options)) {
      await cancelRun(request, run.id)
      console.log(`Cancelled earlier mac release build ${run.id} for this release run.`)
    }
  }

  const deadlineMs = now() + options.timeoutMinutes * 60_000
  const dispatched = await request('POST', `${workflowPath}/dispatches`, {
    body: {
      ref: options.ref,
      inputs: {
        release_run_id: options.releaseRunId,
        release_run_attempt: options.releaseRunAttempt,
        tag: options.tag,
        candidate_sha: options.candidateSha,
        ...(options.javascriptSourceSha
          ? { javascript_source_sha: options.javascriptSourceSha }
          : {})
      }
    },
    signal
  })
  const id = dispatched?.workflow_run_id
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new Error(
      'GitHub dispatch did not return its workflow run ID; refusing ambiguous discovery.'
    )
  }
  console.log(`Dispatched mac release build ${id}: ${dispatched.html_url ?? ''}`)

  let completed = false
  try {
    let run = await readDispatchedRun(request, id, options, signal, pause)
    const headSha = run.head_sha
    while (run.status !== 'completed') {
      signal?.throwIfAborted()
      const remainingMs = deadlineMs - now()
      if (remainingMs <= 0) {
        throw new Error(
          `Timed out after ${options.timeoutMinutes}m waiting for mac release build ${id}.`
        )
      }
      console.log(`Mac release build ${id} is ${run.status}; waiting for completion.`)
      await pause(Math.min(remainingMs, options.pollSeconds * 1_000))
      signal?.throwIfAborted()
      run = await request('GET', `/runs/${id}`, { signal })
      if (!matchesDispatch(run, options, id, headSha)) {
        throw new Error(`Mac release build run ${id} does not match the dispatched workflow.`)
      }
    }
    completed = true
    signal?.throwIfAborted()
    const finishedAt = Date.parse(run.updated_at)
    if (!Number.isFinite(finishedAt) || finishedAt > deadlineMs) {
      throw new Error(`Mac release build ${id} exceeded its original deadline.`)
    }
    if (run.conclusion !== 'success') {
      throw new Error(
        `Mac release build ${run.html_url ?? id} concluded ${run.conclusion ?? 'without a conclusion'}.`
      )
    }
    console.log(`Mac release build succeeded: ${run.html_url ?? id}`)
    return run
  } finally {
    if (!completed) {
      // The authenticated dispatch response, not a title search, owns this run ID.
      try {
        await cancelRun(request, id)
      } catch (error) {
        console.warn(`Could not cancel mac release build ${id}: ${error.message}`)
      }
    }
  }
}

function positiveInteger(value, fallback) {
  if (value == null || value === '') {
    return fallback
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Expected a positive integer, got "${value}".`)
  }
  return parsed
}

function required(value, name) {
  if (!value) {
    throw new Error(`${name} is required.`)
  }
  return value
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const controller = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => controller.abort(new Error('Release-cut cancelled.')))
  }
  try {
    const run = await runReleaseMacBuildWorkflow(readReleaseMacBuildWorkflowOptions(), {
      signal: controller.signal
    })
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `run_id=${run.id}\n`)
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
