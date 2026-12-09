import type { IssueSourcePreference } from '../../shared/repo-types'
import {
  acquire,
  glabHostEnvOptions,
  glabRepoExecOptions,
  glabExecFileAsync,
  release,
  type LocalGitExecOptions,
  type ProjectRef
} from './gl-utils'
import { withProjectRef } from './merge-request-project-resolution'

// glab refuses a no-op close/reopen with these fixed texts; every other failure, including
// "has already been merged", must surface
const GLAB_MR_ALREADY_CLOSED = 'this merge request has been closed'
const GLAB_MR_ALREADY_OPEN = 'this merge request is already open'
// GitLab answers 409 when the `sha` fence no longer matches the source branch head
const MR_HEAD_MOVED_MERGE_ERROR =
  'This merge request changed since you loaded it. Refresh and review the latest commits before merging.'
const GLAB_MR_HEAD_MISMATCH = /\b409\b|sha does not match/i

export async function closeMR(
  repoPath: string,
  iid: number,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  projectRef?: ProjectRef | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withProjectRef<{ ok: true } | { ok: false; error: string }>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef, repoFlag) => {
      await acquire()
      try {
        await glabExecFileAsync(['mr', 'close', String(iid), '-R', repoFlag], {
          ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
          ...glabHostEnvOptions(projectRef, connectionId)
        })
        return { ok: true }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.toLowerCase().includes(GLAB_MR_ALREADY_CLOSED)) {
          return { ok: true }
        }
        return { ok: false, error: msg }
      } finally {
        release()
      }
    },
    { ok: false, error: 'Could not resolve GitLab project for this repository' },
    localGitOptions
  )
}

export async function reopenMR(
  repoPath: string,
  iid: number,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  projectRef?: ProjectRef | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withProjectRef<{ ok: true } | { ok: false; error: string }>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef, repoFlag) => {
      await acquire()
      try {
        await glabExecFileAsync(['mr', 'reopen', String(iid), '-R', repoFlag], {
          ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
          ...glabHostEnvOptions(projectRef, connectionId)
        })
        return { ok: true }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.toLowerCase().includes(GLAB_MR_ALREADY_OPEN)) {
          return { ok: true }
        }
        return { ok: false, error: msg }
      } finally {
        release()
      }
    },
    { ok: false, error: 'Could not resolve GitLab project for this repository' },
    localGitOptions
  )
}

export async function mergeMR(
  repoPath: string,
  iid: number,
  method: 'merge' | 'squash' | 'rebase' = 'merge',
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  projectRef?: ProjectRef | null,
  expectedHeadSha?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withProjectRef<{ ok: true } | { ok: false; error: string }>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef, repoFlag) => {
      await acquire()
      try {
        // Why: omitting both --squash and --rebase yields a regular merge commit.
        const methodFlag =
          method === 'squash' ? ['--squash'] : method === 'rebase' ? ['--rebase'] : []
        const shaFlag = expectedHeadSha ? ['--sha', expectedHeadSha] : []
        await glabExecFileAsync(
          ['mr', 'merge', String(iid), '-R', repoFlag, '--yes', ...methodFlag, ...shaFlag],
          {
            ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
            ...glabHostEnvOptions(projectRef, connectionId)
          }
        )
        return { ok: true }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (expectedHeadSha && GLAB_MR_HEAD_MISMATCH.test(msg)) {
          return { ok: false, error: MR_HEAD_MOVED_MERGE_ERROR }
        }
        return { ok: false, error: msg }
      } finally {
        release()
      }
    },
    { ok: false, error: 'Could not resolve GitLab project for this repository' },
    localGitOptions
  )
}
