import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { GitHubApiRepository, GitHubRepoExecOptions } from './github-api-repository'
import { githubRepositorySlugArg, githubRepositoryWebHost } from './github-api-repository'
import {
  type GitHubInlineDraftImage,
  GITHUB_CLI_DRAFT_IMAGE_UPDATE_REQUIRED,
  InvalidGitHubDraftImage,
  githubCliLacksDraftImageSupport,
  readGitHubDraftImages,
  stageGitHubDraftBody
} from './client/create/stage-draft-images'
import type {
  GitHubCreateIssueFields,
  GitHubCreateIssueResult
} from '../../shared/issue-mutation-types'
import type { IssueSourcePreference } from '../../shared/repo-types'
import type { LocalGitExecOptions } from './gh-utils'
import {
  resolveGitHubRepoExecution,
  resolveIssueGitHubApiRepositorySource
} from './github-api-repository'
import { acquire, extractExecError, ghExecFileAsync, release } from './gh-utils'

function githubIssueErrorMessage(error: unknown): string {
  const { stderr, stdout } = extractExecError(error)
  return stderr.trim() || stdout.trim()
}

async function createIssueWithImages(
  ownerRepo: GitHubApiRepository,
  ghOptions: GitHubRepoExecOptions,
  title: string,
  body: string,
  fields: GitHubCreateIssueFields | undefined,
  images: readonly GitHubInlineDraftImage[]
): Promise<GitHubCreateIssueResult> {
  const dir = await mkdtemp(join(tmpdir(), 'quirky-issue-body-'))
  try {
    const path = join(dir, 'body.md')
    const staged = await stageGitHubDraftBody(dir, body, images)
    await writeFile(path, staged.body, { mode: 0o600 })
    const { stdout } = await ghExecFileAsync(
      [
        'issue',
        'create',
        '--repo',
        githubRepositorySlugArg(ownerRepo),
        `--title=${title}`,
        '--body-file',
        path,
        ...staged.args,
        ...(fields?.labels ?? []).map(
          (label) => `--label=${/[,"]/.test(label) ? `"${label.replaceAll('"', '""')}"` : label}`
        ),
        ...(fields?.assignees ?? []).map((assignee) => `--assignee=${assignee}`)
      ],
      { ...ghOptions, timeout: 60_000, idempotent: false }
    )
    const url = stdout.trim().split('\n').at(-1) ?? ''
    try {
      const parsedUrl = new URL(url)
      const [, owner, repo, kind, id] = parsedUrl.pathname.split('/')
      const number = Number(id)
      if (
        parsedUrl.protocol === 'https:' &&
        parsedUrl.hostname === githubRepositoryWebHost(ownerRepo) &&
        owner?.toLowerCase() === ownerRepo.owner.toLowerCase() &&
        repo?.toLowerCase() === ownerRepo.repo.toLowerCase() &&
        kind === 'issues' &&
        /^[1-9]\d*$/.test(id ?? '') &&
        Number.isSafeInteger(number)
      ) {
        return { ok: true, number, url }
      }
    } catch {
      // The write may have succeeded even if the CLI returned no URL.
    }
    return {
      ok: false,
      error: 'GitHub may have created the issue. Check the issue list before retrying.'
    }
  } catch (error) {
    if (error instanceof InvalidGitHubDraftImage) {
      return { ok: false, error: error.message }
    }
    if (githubCliLacksDraftImageSupport(githubIssueErrorMessage(error))) {
      return { ok: false, error: GITHUB_CLI_DRAFT_IMAGE_UPDATE_REQUIRED }
    }
    return {
      ok: false,
      error: 'GitHub could not publish the attached images. Check the issue list before retrying.'
    }
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {
      console.warn('Could not clean up temporary GitHub attachment files')
    })
  }
}

/**
 * Create a new GitHub issue. Uses `gh api` with explicit owner/repo so the
 * call does not depend on the current working directory having a remote that
 * matches the repo the user picked in the tasks page.
 */
export async function createIssue(
  repoPath: string,
  title: string,
  body: string,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  fields?: GitHubCreateIssueFields,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitHubCreateIssueResult> {
  const trimmedTitle = title.trim()
  if (!trimmedTitle) {
    return { ok: false, error: 'Title is required' }
  }
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    async () =>
      (
        await resolveIssueGitHubApiRepositorySource(
          repoPath,
          preference,
          connectionId,
          localGitOptions
        )
      ).source,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return { ok: false, error: 'Could not resolve GitHub owner/repo for this repository' }
  }
  await acquire()
  try {
    const images = readGitHubDraftImages(body)
    if (images.length > 0) {
      return await createIssueWithImages(ownerRepo, ghOptions, trimmedTitle, body, fields, images)
    }
    const issuesEndpoint = `repos/${ownerRepo.owner}/${ownerRepo.repo}/issues`
    // Why: stdin keeps large inline-image bodies off argv, which has a size cap.
    const createIssueRequest = (issueBody: string) =>
      ghExecFileAsync(['api', '-X', 'POST', issuesEndpoint, '--input', '-'], {
        ...ghOptions,
        stdin: JSON.stringify({
          title: trimmedTitle,
          body: issueBody,
          ...(fields?.labels?.length ? { labels: fields.labels } : {}),
          ...(fields?.assignees?.length ? { assignees: fields.assignees } : {})
        })
      })

    const parseIssue = (stdout: string) =>
      JSON.parse(stdout) as { number?: number; html_url?: string; url?: string }

    let data: { number?: number; html_url?: string; url?: string }
    try {
      const { stdout } = await createIssueRequest(body)
      data = parseIssue(stdout)
    } catch (err) {
      const message = githubIssueErrorMessage(err)
      if (!/body is too long \(maximum is \d+ characters\)/i.test(message)) {
        return { ok: false, error: message }
      }

      // Why: GitHub rejects oversized bodies on create but accepts the same body
      // on update, so establish the issue before attaching its body.
      const { stdout } = await createIssueRequest('')
      data = parseIssue(stdout)
      if (typeof data.number !== 'number') {
        return { ok: false, error: 'Unexpected response from GitHub' }
      }

      try {
        await ghExecFileAsync(
          ['api', '-X', 'PATCH', `${issuesEndpoint}/${data.number}`, '--input', '-'],
          { ...ghOptions, stdin: JSON.stringify({ body }) }
        )
      } catch (patchErr) {
        const patchMessage = githubIssueErrorMessage(patchErr)
        const identity = data.html_url ?? data.url ?? `#${data.number}`
        return {
          ok: true,
          number: data.number,
          url: String(data.html_url ?? data.url ?? ''),
          bodySaveWarning: `Issue ${identity} was created, but saving its body failed: ${patchMessage}`
        }
      }
    }

    if (typeof data.number !== 'number') {
      return { ok: false, error: 'Unexpected response from GitHub' }
    }
    return {
      ok: true,
      number: data.number,
      url: String(data.html_url ?? data.url ?? '')
    }
  } catch (err) {
    if (err instanceof InvalidGitHubDraftImage) {
      return { ok: false, error: err.message }
    }
    return { ok: false, error: githubIssueErrorMessage(err) }
  } finally {
    release()
  }
}
