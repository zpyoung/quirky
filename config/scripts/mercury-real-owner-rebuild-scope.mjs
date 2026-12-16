import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const workflow = '.github/workflows/mercury-real-owner-rebuild.yml'
const policy = 'config/scripts/mercury-real-owner-rebuild-scope.mjs'
const pinDir = 'tests/tools/mercury-real-owner/'
const tool = `${pinDir}fetch-qualified-gateway.sh`
const attributes = [
  '',
  '.github/',
  '.github/workflows/',
  'config/',
  'config/scripts/',
  'tests/',
  'tests/tools/',
  pinDir
].map((dir) => `${dir}.gitattributes`)
const pins = [
  { generation: 'legacy', pin: 'qualified-unsigned-gateway.json' },
  { generation: 'combined', pin: 'combined-unsigned-gateway.json' }
]
const isSha = (value) => /^[a-f0-9]{40}$/.test(value ?? '')
const isId = (value) => Number.isSafeInteger(value) && value > 0

export function selectMercuryPins(diff) {
  const entries = diff?.split('\0')
  const selected =
    entries?.length === 3 && entries[0] === 'M' && entries[2] === ''
      ? pins.find(({ pin }) => entries[1] === pinDir + pin)
      : undefined
  return selected ? [selected] : pins
}

export async function findExactMercuryRebuild(
  { repository, runId, pr, lane },
  get,
  readGitEvidence
) {
  // PR verdict reuse is only for same-repository pushes; never use these checks for releases.
  if (
    pr.base?.ref !== 'main' ||
    pr.base.repo?.full_name !== repository ||
    !isId(pr.base.repo.id) ||
    pr.head?.repo?.id !== pr.base.repo.id ||
    !pr.head.ref ||
    !isId(pr.number) ||
    !isSha(pr.base.sha) ||
    !/^[a-f0-9]{64}$/.test(lane.identity ?? '')
  ) {
    return undefined
  }
  const titlePrefix = `Mercury rebuild PR #${pr.number} | base ${pr.base.sha} | merge `
  const params = new URLSearchParams({
    branch: pr.head.ref,
    event: 'pull_request',
    status: 'success',
    per_page: '5'
  })
  const { workflow_runs: runs } = await get(
    `/actions/workflows/mercury-real-owner-rebuild.yml/runs?${params}`
  )
  for (const run of runs ?? []) {
    const merge =
      run.display_title?.startsWith(titlePrefix) && run.display_title.slice(titlePrefix.length)
    if (
      !isSha(merge) ||
      !isId(run.id) ||
      String(run.id) === runId ||
      !isId(run.run_attempt) ||
      run.event !== 'pull_request' ||
      run.path !== workflow ||
      run.status !== 'completed' ||
      run.conclusion !== 'success' ||
      run.head_branch !== pr.head.ref ||
      run.repository?.id !== pr.base.repo.id ||
      run.head_repository?.id !== pr.base.repo.id ||
      !isSha(run.head_sha)
    ) {
      continue
    }
    const { jobs } = await get(
      `/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=10`
    )
    const completed = jobs?.some(
      (job) =>
        job.head_sha === run.head_sha &&
        job.run_attempt === run.run_attempt &&
        job.name === `pinned ${lane.generation} gateway rebuilds from source to the same digests` &&
        job.status === 'completed' &&
        job.conclusion === 'success' &&
        job.labels?.includes('macos-15') &&
        job.steps?.some(
          (step) =>
            step.name === `Rebuild and verify pinned digests (${lane.identity})` &&
            step.status === 'completed' &&
            step.conclusion === 'success'
        )
    )
    if (!completed) {
      continue
    }
    // The title and job name alone can be forged by PR workflow code.
    const source = readGitEvidence(run.head_sha, merge, lane)
    if (
      source?.parents.length === 2 &&
      source.parents[0] === `parent ${pr.base.sha}` &&
      source.parents[1] === `parent ${run.head_sha}` &&
      source.headIdentity === lane.identity &&
      source.mergeIdentity === lane.identity
    ) {
      return run.id
    }
  }
  return undefined
}

function git(...args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000
  }).trimEnd()
}

function fingerprint(ref, lane) {
  const paths = [workflow, policy, tool, pinDir + lane.pin]
  const index = git('ls-tree', '-z', ref, '--', ...paths, ...attributes)
  const entries = index.split('\0').filter(Boolean)
  if (
    !paths.every((path) => entries.some((entry) => entry.endsWith(`\t${path}`))) ||
    entries.some((entry) => !/^100(?:644|755) blob [a-f0-9]{40}\t/.test(entry))
  ) {
    return undefined
  }
  return createHash('sha256').update(index).digest('hex')
}

function readGitEvidence(head, merge, lane) {
  try {
    git('fetch', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', head, merge)
    const parents = git('cat-file', '-p', merge)
      .split('\n\n', 1)[0]
      .split('\n')
      .filter((line) => line.startsWith('parent '))
    return {
      parents,
      headIdentity: fingerprint(head, lane),
      mergeIdentity: fingerprint(merge, lane)
    }
  } catch (error) {
    console.log(`Previous rebuild source not available: ${error.message}`)
    return undefined
  }
}

async function main(env) {
  let selected = pins
  let reusedRun
  try {
    const { pull_request: pr } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
    const [base, head] = git('rev-parse', 'HEAD^1', 'HEAD^2').split('\n')
    if (env.GITHUB_EVENT_NAME === 'pull_request' && base === pr.base.sha && head === pr.head.sha) {
      selected = selectMercuryPins(
        git(
          'diff',
          '--name-status',
          '--no-renames',
          '-z',
          base,
          'HEAD',
          '--',
          workflow,
          policy,
          pinDir,
          ...attributes
        )
      )
    }
    selected = selected.map((lane) => ({ ...lane, identity: fingerprint('HEAD', lane) }))
    if (selected.length === 1 && env.GH_TOKEN) {
      reusedRun = await findExactMercuryRebuild(
        { repository: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID, pr, lane: selected[0] },
        async (path) => {
          const response = await fetch(
            `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}${path}`,
            {
              headers: {
                Accept: 'application/vnd.github+json',
                Authorization: `Bearer ${env.GH_TOKEN}`
              },
              signal: AbortSignal.timeout(10_000)
            }
          )
          if (!response.ok) {
            throw new Error(`GitHub Actions lookup returned HTTP ${response.status}`)
          }
          return response.json()
        },
        readGitEvidence
      )
    }
  } catch (error) {
    console.log(`Rebuild evidence unavailable: ${error.message}`)
  }
  appendFileSync(
    env.GITHUB_OUTPUT,
    `matrix=${JSON.stringify({ include: selected })}\nreuse=${Boolean(reusedRun)}\n`
  )
  if (reusedRun) {
    const summary = `Reused the successful ${selected[0].generation} source rebuild from [run ${reusedRun}](${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${reusedRun}).`
    appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`)
    console.log(summary)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.env)
}
