import { localRuntimeApi } from '@/runtime/local-runtime-call.test-fixture'
import { describe, expect, it } from 'vitest'
import { parseGitHubIssueOrPRLink } from '@/lib/github-links'
import type { RepoOption } from './smart-workspace-name-field-model'
import { resolveSmartWorkspaceGithubDirectLink } from './smart-workspace-github-direct-link'

const slugs: Record<string, { owner: string; repo: string; host: string } | null> = {
  'repo-cloud': null,
  'repo-quirky': { owner: 'zpyoung', repo: 'quirky', host: 'github.com' }
}
const runtime = localRuntimeApi({
  'github.repoSlug': ({ repo }: { repo: string }) =>
    slugs[repo.replace('path:/repos/', '')] ?? null,
  'github.workItemByOwnerRepo': () => null
})

Object.assign(globalThis, { window: { api: { runtime } } })

function repo(id: string): RepoOption {
  return { id, path: `/repos/${id}`, displayName: id, badgeColor: '#000000', addedAt: 0 }
}

describe('resolveSmartWorkspaceGithubDirectLink', () => {
  it('offers a project switch when the selected repo has no GitHub origin and the lookup misses', async () => {
    const cloud = repo('repo-cloud')
    const quirky = repo('repo-quirky')
    const directLink = parseGitHubIssueOrPRLink('https://github.com/zpyoung/quirky/pull/36891')
    if (!directLink) {
      throw new Error('expected a GitHub PR link')
    }
    const result = await resolveSmartWorkspaceGithubDirectLink({
      directLink,
      crossRepoSwitchTarget: 'project',
      repoBackedSearchTargets: [],
      selectedRepo: cloud,
      githubSourceContext: null,
      repos: [cloud, quirky],
      repoSlugCache: new Map(),
      handledCrossRepoUrlRef: { current: null },
      query: 'https://github.com/zpyoung/quirky/pull/36891'
    })
    expect(result.items).toEqual([])
    expect(result.prompt?.matchingRepo?.id).toBe('repo-quirky')
  })
})
