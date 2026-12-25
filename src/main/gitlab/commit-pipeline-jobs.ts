import type { GitLabPipelineJob } from '../../shared/gitlab-types'
import {
  acquire,
  getGlabKnownHosts,
  glabExecFileAsync,
  glabHostnameArgs,
  glabRepoExecOptions,
  parseGlabJsonList,
  release,
  type ProjectRef
} from './gl-utils'
import { fetchPipelineJobs } from './pipeline-job-graph'
import { encodedProject } from './project-path-encoding'

/** The jobs of a merge request's newest pipeline on `commit` itself; null when they can't be read.
 *  A merged-results pipeline runs on another commit, so it isn't one. */
export async function getCommitPipelineJobs(
  repoPath: string,
  projectRef: ProjectRef,
  mergeRequest: number,
  commit: string
): Promise<GitLabPipelineJob[] | null> {
  // The link comes from a chat, so it may name a host this person never signed in to.
  if (!(await getGlabKnownHosts()).includes(projectRef.host)) {
    return null
  }
  await acquire()
  try {
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(projectRef),
        `projects/${encodedProject(projectRef.path)}/merge_requests/${mergeRequest}/pipelines?per_page=100`
      ],
      glabRepoExecOptions(repoPath)
    )
    const ids = parseGlabJsonList<{ id?: number; sha?: string }>(stdout).flatMap(({ id, sha }) =>
      sha === commit && id ? [id] : []
    )
    return ids.length > 0 ? await fetchPipelineJobs(repoPath, projectRef, Math.max(...ids)) : []
  } catch (error) {
    console.warn('Reading the GitLab pipeline of a commit failed:', error)
    return null
  } finally {
    release()
  }
}
