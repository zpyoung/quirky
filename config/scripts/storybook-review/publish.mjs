import { execFile } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const MARKER = '<!-- storybook-pr-review -->'
const WORKFLOW = 'Storybook review'
const WORKFLOW_PATH = '.github/workflows/storybook-review.yml'
const SHA = /^[0-9a-f]{40}$/
const STATUS = ['new', 'modified', 'related', 'removed']
const MAX_DATA_BYTES = 64 * 1024 * 1024
const MAX_HTML_BYTES = 8 * 1024 * 1024
const COMPACT_FORMAT = 'summary-v1'
const COMMENT_TEXT_LIMIT = 120
const JPEG_PREFIX = 'data:image/jpeg;base64,'
const exec = promisify(execFile)

function hasKeys(value, keys) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

function jpegData(value) {
  if (
    typeof value !== 'string' ||
    !value.startsWith(JPEG_PREFIX) ||
    value.length > MAX_HTML_BYTES
  ) {
    return false
  }
  const payload = value.slice(JPEG_PREFIX.length)
  if (payload.length < 8 || payload.length % 4 !== 0) {
    return false
  }
  const digits = payload.endsWith('==')
    ? payload.length - 2
    : payload.endsWith('=')
      ? payload.length - 1
      : payload.length
  if (/[^A-Za-z0-9+/]/.test(payload.slice(0, digits)) || !payload.startsWith('/9j/')) {
    return false
  }
  const tail = payload.slice(-8)
  const decoded = Buffer.from(tail, 'base64')
  return decoded.toString('base64') === tail && decoded.subarray(-2).equals(JPEG_END)
}

const JPEG_END = Buffer.from([0xff, 0xd9])
const validShots = (value) =>
  hasKeys(value, ['dark', 'light']) && jpegData(value.dark) && jpegData(value.light)
const validText = (value) => typeof value === 'string' && value.length > 0 && value.length <= 1024
const validSHA = (value) => typeof value === 'string' && value.length === 40 && SHA.test(value)
const positiveId = (value) => Number.isSafeInteger(value) && value > 0

export function validateReview(review, head) {
  const invalid = () => {
    throw new Error('Invalid Storybook review data')
  }
  const compact = review?.format === COMPACT_FORMAT
  if (
    !hasKeys(
      review,
      compact ? ['format', 'base', 'head', 'stories'] : ['base', 'head', 'stories']
    ) ||
    !validSHA(review.base) ||
    !validSHA(review.head) ||
    review.head !== head ||
    !Array.isArray(review.stories) ||
    review.stories.length > 10_000
  ) {
    invalid()
  }

  const ids = new Set()
  const fields = compact
    ? ['id', 'title', 'name', 'status']
    : ['id', 'title', 'name', 'status', 'before', 'after']
  for (const story of review.stories) {
    if (
      !hasKeys(story, fields) ||
      !validText(story.id) ||
      /[^a-z0-9-]/.test(story.id) ||
      ids.has(story.id) ||
      !STATUS.includes(story.status)
    ) {
      invalid()
    }
    if (compact) {
      if (!validSummaryText(story.title) || !validSummaryText(story.name)) {
        invalid()
      }
    } else if (
      !validText(story.title) ||
      !validText(story.name) ||
      (story.status === 'new'
        ? story.before !== null
        : story.before !== null && !validShots(story.before)) ||
      (story.status === 'removed' ? story.after !== null : !validShots(story.after))
    ) {
      invalid()
    }
    ids.add(story.id)
  }
  return review
}

export function matchesPullRequest(pr, run, repoId) {
  return (
    pr?.state === 'open' &&
    !pr.draft &&
    pr.base?.repo?.id === repoId &&
    // Fork runs can lack a linked PR. The run title records the original target in either case.
    run.display_title === `${WORKFLOW} into ${pr.base.ref}` &&
    (!run.pull_requests?.length ||
      run.pull_requests.some(
        ({ number, base }) => number === pr.number && base?.ref === pr.base.ref
      )) &&
    positiveId(run.head_repository?.id) &&
    pr.head?.repo?.id === run.head_repository.id &&
    pr.head?.ref === run.head_branch &&
    pr.head?.sha === run.head_sha
  )
}

export function supersedes(candidate, run, pull) {
  return (
    candidate.head_repository?.id === run.head_repository.id &&
    candidate.head_branch === run.head_branch &&
    candidate.head_sha === run.head_sha &&
    candidate.display_title === run.display_title &&
    (candidate.id === run.id
      ? candidate.run_attempt > run.run_attempt
      : candidate.run_number > run.run_number &&
        (!candidate.pull_requests?.length ||
          candidate.pull_requests.some((pr) => pr.number === pull)))
  )
}

export function reviewArtifactKind(artifact, run) {
  if (
    artifact.expired ||
    !positiveId(artifact.id) ||
    !(Date.parse(artifact.created_at) >= Date.parse(run.run_started_at))
  ) {
    return null
  }
  for (const kind of ['storybook-review-data', 'storybook-preview']) {
    if (artifact.name === `${kind}-attempt-${run.run_attempt}`) {
      return kind
    }
  }
  return null
}

export function stickyComment(comments) {
  return comments.find(
    ({ body, user, id }) =>
      positiveId(id) &&
      user?.type === 'Bot' &&
      user.login === 'github-actions[bot]' &&
      typeof body === 'string' &&
      (body === MARKER || body.startsWith(`${MARKER}\n`))
  )
}

function normalizeCommentText(value) {
  return value
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .slice(0, COMMENT_TEXT_LIMIT)
}

function validSummaryText(value) {
  return (
    typeof value === 'string' &&
    value.length <= COMMENT_TEXT_LIMIT &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  )
}

function markdownText(value, compact) {
  return (compact ? value : normalizeCommentText(value)).replace(
    /[^\p{L}\p{N} ]/gu,
    (ch) => `&#${ch.codePointAt(0)};`
  )
}

export function commentBody({
  head,
  baseRef,
  runUrl,
  review,
  changesUrl,
  affectedUrl,
  bundleUrl,
  notice
}) {
  const lines = [
    MARKER,
    '### Storybook review',
    '',
    `Commit \`${head.slice(0, 12)}\` into ${markdownText(baseRef, false)} · [Actions run](${runUrl})`
  ]
  if (review?.stories.length) {
    const counts = { new: 0, modified: 0, related: 0, removed: 0 }
    const examples = []
    const compact = review.format === COMPACT_FORMAT
    for (const { status, title, name } of review.stories) {
      counts[status]++
      if (status !== 'related' && examples.length < 8) {
        examples.push(
          `- ${markdownText(title, compact)} — ${markdownText(name, compact)} (${status})`
        )
      }
    }
    const changed = counts.new + counts.modified + counts.removed
    lines.push(
      '',
      `${changed} changed · ${review.stories.length} affected (${STATUS.map((status) => `${counts[status]} ${status}`).join(', ')})`
    )
    if (examples.length) {
      lines.push('', ...examples)
    }
    if (changed > examples.length) {
      lines.push(`- …and ${changed - examples.length} more changed stories`)
    }
    const links = []
    if (changesUrl) {
      links.push(`[Review changed stories](${changesUrl})`)
    }
    if (affectedUrl) {
      links.push(`[All affected](${affectedUrl})`)
    }
    if (bundleUrl) {
      links.push(`[Full Storybook (ZIP)](${bundleUrl})`)
    }
    if (links.length) {
      lines.push('', links.join(' · '))
    }
    if (!changesUrl || !affectedUrl) {
      lines.push(
        '',
        bundleUrl
          ? 'GitHub inline preview unavailable for one or more views. Use the Actions bundle instead.'
          : 'GitHub inline preview unavailable for one or more views, and no Actions bundle is available.'
      )
    }
    if (bundleUrl) {
      lines.push(
        '',
        'Unzip the bundle and serve its root with a local static server (for example, `python3 -m http.server --bind 127.0.0.1`). Open `review.html` for changed stories, `affected.html` for all affected stories, or `index.html` for full Storybook.'
      )
    }
  }
  if (notice) {
    lines.push('', notice)
  }
  return lines.join('\n')
}

function githubApi({ token, apiUrl, repository }) {
  const root = `${apiUrl}/repos/${repository}`
  async function request(path, { method = 'GET', body } = {}) {
    return fetch(`${root}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2026-03-10',
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000)
    })
  }
  async function json(path, options) {
    const response = await request(path, options)
    if (!response.ok) {
      throw new Error(`GitHub API request failed (${response.status})`)
    }
    return response.status === 204 ? null : response.json()
  }
  async function* pages(path, arrayKey) {
    for (let page = 1; ; page++) {
      const response = await request(
        `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`
      )
      if (!response.ok) {
        throw new Error(`GitHub API list request failed (${response.status})`)
      }
      const data = await response.json()
      yield arrayKey ? data[arrayKey] : data
      if (!response.headers.get('link')?.includes('rel="next"')) {
        return
      }
    }
  }
  return { request, json, pages }
}

async function resolvePull(api, run, repoId) {
  const numbers = [...new Set(run.pull_requests?.map(({ number }) => number).filter(positiveId))]
  if (numbers.length) {
    const prs = await Promise.all(numbers.map((number) => api.json(`/pulls/${number}`)))
    const matches = prs.filter((pr) => matchesPullRequest(pr, run, repoId))
    return matches.length === 1 ? matches[0] : null
  }

  // Fork runs may have no linked PRs in the payload. Never guess between multiple matches.
  const source = run.head_repository?.owner?.login
  if (!source || !run.head_branch) {
    return null
  }
  const query = new URLSearchParams({ state: 'open', head: `${source}:${run.head_branch}` })
  let match = null
  for await (const prs of api.pages(`/pulls?${query}`)) {
    for (const pr of prs) {
      if (
        !matchesPullRequest(pr, run, repoId) ||
        Date.parse(pr.created_at) > Date.parse(run.created_at)
      ) {
        continue
      }
      if (match !== null) {
        return null
      }
      match = pr
    }
  }
  return match
}

async function isCurrent(api, run, pull, repoId) {
  const query = new URLSearchParams({
    event: 'pull_request',
    head_sha: run.head_sha,
    branch: run.head_branch
  })
  for await (const runs of api.pages(
    `/actions/workflows/${run.workflow_id}/runs?${query}`,
    'workflow_runs'
  )) {
    if (runs.some((candidate) => supersedes(candidate, run, pull))) {
      return false
    }
  }
  // Read the PR last: a new head can land during the workflow runs request.
  return matchesPullRequest(await api.json(`/pulls/${pull}`), run, repoId)
}

async function artifactReview(api, artifact, head) {
  if (artifact.size_in_bytes > MAX_DATA_BYTES) {
    throw new Error('Storybook review data exceeds the download limit')
  }
  const response = await api.request(`/actions/artifacts/${artifact.id}/zip`)
  const location = response.headers.get('location')
  if (response.status !== 302 || !location || new URL(location).protocol !== 'https:') {
    throw new Error('GitHub did not return a Storybook review data download')
  }
  // The signed storage URL does not get the repository token. Extract only the exact JSON
  // entry to stdout; no archive paths are ever written to the runner filesystem.
  const download = await fetch(location, { redirect: 'error', signal: AbortSignal.timeout(60_000) })
  if (!download.ok || !download.body) {
    throw new Error('Could not download Storybook review data')
  }
  const dir = await mkdtemp(join(process.env.RUNNER_TEMP || tmpdir(), 'storybook-review-'))
  try {
    const zip = join(dir, 'data.zip')
    let bytes = 0
    const limit = new Transform({
      transform(chunk, _encoding, done) {
        bytes += chunk.length
        if (bytes > MAX_DATA_BYTES) {
          return done(new Error('Storybook review data exceeds the download limit'))
        }
        done(null, chunk)
      }
    })
    await pipeline(Readable.fromWeb(download.body), limit, createWriteStream(zip))
    let data
    try {
      const { stdout } = await exec('unzip', ['-p', zip, 'review.json'], {
        maxBuffer: MAX_DATA_BYTES,
        timeout: 15_000
      })
      data = JSON.parse(stdout)
    } catch {
      throw new Error('Invalid Storybook review data archive')
    }
    return validateReview(data, head)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function imagesFitInline(review) {
  if (review.format === COMPACT_FORMAT) {
    return false
  }
  // Both views embed every screenshot so the changed/all toggle works without fetching.
  let bytes = 0
  for (const { before, after } of review.stories) {
    if (before) {
      bytes += before.light.length + before.dark.length
    }
    if (after) {
      bytes += after.light.length + after.dark.length
    }
    if (bytes > MAX_HTML_BYTES) {
      return false
    }
  }
  return true
}

export function serializeReviewData(review) {
  // The bundle already has the full evidence. Do not serialize screenshots
  // that could never fit in an inline preview into the publisher's artifact.
  if (imagesFitInline(review)) {
    const data = JSON.stringify(review)
    if (Buffer.byteLength(data) <= MAX_HTML_BYTES) {
      return data
    }
  }
  const { base, head, stories } = review
  // Only comment-length names are needed here. The validated story count,
  // IDs and truncated text keep the summary comfortably under the ZIP limit.
  return JSON.stringify({
    format: COMPACT_FORMAT,
    base,
    head,
    stories: stories.map(({ id, title, name, status }) => ({
      id,
      title: normalizeCommentText(title),
      name: normalizeCommentText(name),
      status
    }))
  })
}

async function inlineArtifact(api, renderReview, review, run, pull, pullUrl, name, all) {
  const body = renderReview(review, { embedded: true, all })
  if (Buffer.byteLength(body) > MAX_HTML_BYTES) {
    console.warn(`${name}: GitHub inline artifact is too large`)
    return null
  }
  const response = await api
    .request(`/pulls/${pull}/artifacts/${encodeURIComponent(name)}`, {
      method: 'PUT',
      body: { type: 'embedded_html', body, commit_oid: run.head_sha }
    })
    .catch(() => null)
  if (!response?.ok) {
    await response?.body?.cancel()
    console.warn(
      `${name}: GitHub inline artifacts unavailable${response ? ` (${response.status})` : ''}`
    )
    return null
  }
  const artifact = await response.json().catch(() => null)
  return positiveId(artifact?.number) ? `${pullUrl}/artifacts/${artifact.number}` : null
}

async function publish() {
  const { GITHUB_EVENT_PATH, GITHUB_REPOSITORY, GITHUB_API_URL, GITHUB_SERVER_URL, GH_TOKEN } =
    process.env
  const event = JSON.parse(await readFile(GITHUB_EVENT_PATH, 'utf8'))
  const { workflow_run: run, repository } = event
  if (
    event.action !== 'completed' ||
    run?.status !== 'completed' ||
    run?.event !== 'pull_request' ||
    (run.name !== WORKFLOW && run.name !== run.display_title) ||
    run.path?.split('@')[0] !== WORKFLOW_PATH ||
    !positiveId(repository?.id) ||
    run.repository?.id !== repository.id ||
    !positiveId(run.id) ||
    !positiveId(run.run_attempt) ||
    !positiveId(run.workflow_id) ||
    !validSHA(run.head_sha)
  ) {
    return
  }

  const api = githubApi({ token: GH_TOKEN, apiUrl: GITHUB_API_URL, repository: GITHUB_REPOSITORY })
  const pr = await resolvePull(api, run, repository.id)
  const pull = pr?.number
  if (!positiveId(pull) || !(await isCurrent(api, run, pull, repository.id))) {
    return
  }
  const repoUrl = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}`
  const runUrl = `${repoUrl}/actions/runs/${run.id}`
  const pullUrl = `${repoUrl}/pull/${pull}`
  const message = { head: run.head_sha, baseRef: pr.base.ref, runUrl }
  if (run.conclusion === 'success') {
    const artifacts = new Map()
    for await (const page of api.pages(`/actions/runs/${run.id}/artifacts`, 'artifacts')) {
      for (const artifact of page) {
        const kind = reviewArtifactKind(artifact, run)
        if (kind) {
          artifacts.set(kind, artifact)
        }
      }
    }
    const data = artifacts.get('storybook-review-data')
    if (data) {
      try {
        message.review = await artifactReview(api, data, run.head_sha)
      } catch (error) {
        console.warn(error.message)
        message.notice = 'The completed review did not provide usable review data.'
      }
    }
    if (message.review?.stories.length) {
      const bundle = artifacts.get('storybook-preview')
      if (bundle) {
        message.bundleUrl = `${runUrl}/artifacts/${bundle.id}`
      }
    } else if (message.review) {
      message.notice = 'No stories were affected.'
    } else if (!message.notice) {
      message.notice = 'The completed review did not publish review data.'
    }
  } else {
    message.notice = ['cancelled', 'skipped', 'neutral'].includes(run.conclusion)
      ? 'No Storybook preview was produced for this commit.'
      : 'Storybook review failed. See the Actions run for details.'
  }

  let sticky
  for await (const page of api.pages(`/issues/${pull}/comments`)) {
    sticky = stickyComment(page)
    if (sticky) {
      break
    }
  }
  if (!sticky && !message.review?.stories.length) {
    return
  }
  if (!(await isCurrent(api, run, pull, repository.id))) {
    return
  }

  if (message.review?.stories.length && imagesFitInline(message.review)) {
    const { renderReview } = await import('./render.mjs')
    message.changesUrl = await inlineArtifact(
      api,
      renderReview,
      message.review,
      run,
      pull,
      pullUrl,
      'Storybook changes',
      false
    )
    if (!(await isCurrent(api, run, pull, repository.id))) {
      return
    }
    message.affectedUrl = await inlineArtifact(
      api,
      renderReview,
      message.review,
      run,
      pull,
      pullUrl,
      'Storybook affected',
      true
    )
    if (!(await isCurrent(api, run, pull, repository.id))) {
      return
    }
  }
  if (!sticky && !message.changesUrl && !message.affectedUrl && !message.bundleUrl) {
    return
  }
  const body = commentBody(message)
  if (sticky?.body === body) {
    return
  }
  await api.json(sticky ? `/issues/comments/${sticky.id}` : `/issues/${pull}/comments`, {
    method: sticky ? 'PATCH' : 'POST',
    body: { body }
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await publish()
}
