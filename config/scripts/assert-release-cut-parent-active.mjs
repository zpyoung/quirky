import { pathToFileURL } from 'node:url'
import { createGitHubApiClient } from './run-release-mac-build-workflow.mjs'

export async function assertReleaseCutParentActive({
  apiBaseUrl,
  repo,
  token,
  runId,
  runAttempt,
  fetchImpl = fetch
}) {
  if (!/^[1-9][0-9]*$/.test(runId ?? '')) {
    throw new Error('A valid parent release-cut run ID is required.')
  }
  const request = createGitHubApiClient({ apiBaseUrl, repo, token }, fetchImpl)
  const run = await request('GET', `/runs/${runId}`)
  if (
    String(run.id) !== runId ||
    run.event !== 'workflow_dispatch' ||
    run.path !== '.github/workflows/release-cut.yml' ||
    run.head_branch !== 'main' ||
    run.head_repository?.full_name !== repo ||
    // Pre-upgrade parent runs did not pass an attempt. New dispatches always do.
    (runAttempt && String(run.run_attempt) !== runAttempt) ||
    run.status !== 'in_progress' ||
    run.conclusion !== null
  ) {
    throw new Error(
      `Parent release-cut run ${runId} is not the active trusted attempt; refusing to upload release artifacts.`
    )
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertReleaseCutParentActive({
    apiBaseUrl: process.env.GITHUB_API_URL,
    repo: process.env.GITHUB_REPOSITORY,
    token: process.env.GH_TOKEN,
    runId: process.env.PARENT_RUN,
    runAttempt: process.env.PARENT_RUN_ATTEMPT
  }).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
