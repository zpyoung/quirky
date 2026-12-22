import { describe, expect, it } from 'vitest'
import { gitHubRepoParams, localGitHubRepoParams } from './github-repo-rpc-params'

const sshSource = {
  kind: 'task-source',
  provider: 'github',
  projectId: 'project-1',
  hostId: 'ssh:build-box',
  repoId: 'repo-1'
} as const

describe('GitHub repo selectors for this machine', () => {
  it.each([
    ['the checkout path over the shared id', { repoPath: '/repo', repoId: 'repo-1' }, 'path:/repo'],
    ['the id without a path', { repoPath: '', repoId: 'repo-1' }, 'id:repo-1']
  ])('names %s', (_label, local, repo) => {
    expect(localGitHubRepoParams(local)).toEqual({ repo })
  })

  it('carries the owning host from the task source', () => {
    expect(localGitHubRepoParams({ repoPath: '/repo', sourceContext: sshSource })).toEqual({
      repo: 'path:/repo',
      repoHostId: 'ssh:build-box'
    })
  })

  it('refuses a source and row that name different hosts', () => {
    expect(() =>
      localGitHubRepoParams({
        repoPath: '/repo',
        sourceContext: sshSource,
        repoOwnerExecutionHostId: 'local'
      })
    ).toThrow('does not match repository host')
  })

  it('sends a paired server only its own repo id', () => {
    expect(
      gitHubRepoParams({ kind: 'environment', environmentId: 'env-1' }, 'server-repo', {
        repoPath: '/repo',
        sourceContext: sshSource
      })
    ).toEqual({ repo: 'server-repo' })
  })
})
