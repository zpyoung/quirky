import { describe, expect, it } from 'vitest'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import { fanOutSmartSearch } from './smart-source-fan-out'

function fakeClient(byMethod: Record<string, unknown>) {
  const client = rpcTestClient((method) => {
    const result = byMethod[method]
    return result instanceof Error ? rpcFail(result.message) : rpcOk(result ?? { items: [] })
  })
  return { client, methods: () => client.sendRequest.mock.calls.map(([method]) => method) }
}

const workItem = {
  state: 'open',
  url: '',
  labels: [],
  updatedAt: '2020-01-01T00:00:00.000Z',
  author: null
}

const linearIssue = {
  url: '',
  state: { name: 'Todo', type: 'unstarted', color: '#000' },
  team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
  labels: [],
  priority: 0,
  updatedAt: '2020-01-01T00:00:00.000Z'
}

const smartArgs = {
  mode: 'smart' as const,
  query: 'bug',
  repoId: 'repo-1',
  githubAvailable: true,
  gitlabAvailable: true,
  linearAvailable: true,
  jiraAvailable: false,
  jiraSiteId: null,
  mrStateFilter: 'opened' as const,
  linearWorkspaceId: null
}

describe('fanOutSmartSearch', () => {
  it('fans out to every provider in smart mode and stamps repoId', async () => {
    const { client, methods } = fakeClient({
      'github.listWorkItems': {
        items: [{ ...workItem, id: 'g1', type: 'issue', number: 1, title: 'A' }]
      },
      'gitlab.listWorkItems': {
        items: [{ ...workItem, id: 'gl1', type: 'mr', number: 2, title: 'B' }]
      },
      'linear.searchIssues': {
        items: [{ ...linearIssue, id: 'l1', identifier: 'ENG-1', title: 'C' }]
      },
      'repo.searchRefs': { refDetails: [{ refName: 'main', localBranchName: 'main' }] }
    })
    const result = await fanOutSmartSearch({ client, ...smartArgs })
    expect(methods().sort()).toEqual([
      'github.listWorkItems',
      'gitlab.listWorkItems',
      'linear.searchIssues',
      'repo.searchRefs'
    ])
    expect(result.githubItems[0]).toMatchObject({ number: 1, repoId: 'repo-1' })
    expect(result.gitlabItems[0]).toMatchObject({ number: 2, repoId: 'repo-1' })
    expect(result.linearIssues[0]).toMatchObject({ identifier: 'ENG-1' })
    expect(result.branches).toEqual([{ refName: 'main', localBranchName: 'main' }])
    expect(result.error).toBe('')
  })

  it('swallows a single provider failure in smart mode (best-effort)', async () => {
    const { client } = fakeClient({
      'github.listWorkItems': new Error('gh down'),
      'gitlab.listWorkItems': {
        items: [{ ...workItem, id: 'gl1', type: 'mr', number: 2, title: 'B' }]
      },
      'linear.searchIssues': { items: [] },
      'repo.searchRefs': { refDetails: [] }
    })
    const result = await fanOutSmartSearch({ client, ...smartArgs })
    expect(result.error).toBe('')
    expect(result.gitlabItems).toHaveLength(1)
  })

  it('surfaces the error for a single-provider mode', async () => {
    const { client, methods } = fakeClient({ 'gitlab.listWorkItems': new Error('gl boom') })
    const result = await fanOutSmartSearch({ ...smartArgs, mode: 'gitlab', client })
    expect(methods()).toEqual(['gitlab.listWorkItems'])
    expect(result.error).toBe('gl boom')
  })

  it.each([
    [
      'only searches branches in smart mode when the query is non-empty',
      { query: '' },
      'repo.searchRefs'
    ],
    [
      'skips GitHub in smart mode when GitHub is unavailable',
      { githubAvailable: false },
      'github.listWorkItems'
    ]
  ])('%s', async (_name, overrides, skipped) => {
    const { client, methods } = fakeClient({})
    await fanOutSmartSearch({ ...smartArgs, ...overrides, client })
    expect(methods()).not.toContain(skipped)
  })

  it('does not send oversized source queries to any provider', async () => {
    const { client, methods } = fakeClient({})
    const result = await fanOutSmartSearch({ ...smartArgs, query: 'x'.repeat(2049), client })
    expect(methods()).toEqual([])
    expect(result).toMatchObject({
      githubItems: [],
      gitlabItems: [],
      linearIssues: [],
      branches: []
    })
  })
})
