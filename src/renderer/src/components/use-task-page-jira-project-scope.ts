import { useState } from 'react'
import type { Repo } from '../../../shared/repo-types'
import type { JiraProjectReference } from '../../../shared/jira-project-reference'
import { getRepoExecutionHostId, type ExecutionHostId } from '../../../shared/execution-host'
import { resolveJiraSourceHostId } from '../../../shared/jira-source-host'
import { getRepoHostIdentity } from '@/store/slices/repo-host-identity'
import {
  readJiraProjectOverrides,
  writeJiraProjectOverride,
  type JiraProjectOverride
} from './jira-project-override-session'

export function useTaskPageJiraProjectScope(
  repos: readonly Repo[],
  selectedRepos: readonly Repo[],
  preselectedRepoId: string | undefined,
  hostId: ExecutionHostId,
  siteId: string | null | undefined
) {
  const preselectedRepos = preselectedRepoId
    ? repos.filter((entry) => entry.id === preselectedRepoId)
    : []
  const selectedRepo = selectedRepos.length === 1 ? selectedRepos[0] : null
  const preselectedRepo = preselectedRepos.length === 1 ? preselectedRepos[0] : null
  const repo =
    !preselectedRepoId || selectedRepo?.id === preselectedRepoId
      ? selectedRepo
      : preselectedRepos.length > 1
        ? null
        : preselectedRepo &&
            resolveJiraSourceHostId({
              workspaceHostId: getRepoExecutionHostId(preselectedRepo)
            }) === hostId
          ? preselectedRepo
          : selectedRepo
  const scopeKey = JSON.stringify([hostId, repo ? getRepoHostIdentity(repo) : null, siteId ?? null])
  const [overrides, setOverrides] =
    useState<ReadonlyMap<string, JiraProjectOverride>>(readJiraProjectOverrides)
  const override = overrides.get(scopeKey)
  const defaultProject =
    repo && resolveJiraSourceHostId({ workspaceHostId: getRepoExecutionHostId(repo) }) === hostId
      ? (repo.defaultJiraProject ?? null)
      : null
  const scopedDefaultProject =
    defaultProject && (!siteId || siteId === 'all' || defaultProject.siteId === siteId)
      ? defaultProject
      : null
  const pick =
    override &&
    override.defaultProject?.id === scopedDefaultProject?.id &&
    override.defaultProject?.siteId === scopedDefaultProject?.siteId
      ? override.project
      : undefined
  const jiraProjectFilter = pick === undefined ? scopedDefaultProject : pick
  const setJiraProjectFilter = (project: JiraProjectReference | null): void => {
    setOverrides(
      writeJiraProjectOverride(scopeKey, { project, defaultProject: scopedDefaultProject })
    )
  }
  return { jiraProjectFilter, setJiraProjectFilter, jiraDefaultProjectFilter: scopedDefaultProject }
}
