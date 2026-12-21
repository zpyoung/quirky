import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'
import { RuntimeRepositoryRefQueries } from './runtime-repository-ref-queries'
import { getBaseRefDefault, searchBaseRefDetails } from '../git/repo'

vi.mock('../git/repo', () => ({
  getBaseRefDefault: vi.fn(async () => 'origin/main'),
  getRemoteCount: vi.fn(async () => 1),
  searchBaseRefDetails: vi.fn(async () => [])
}))

const repo: Repo = {
  id: 'remote-repo',
  path: '/repo',
  displayName: 'remote',
  badgeColor: 'blue',
  addedAt: 1,
  connectionId: 'ssh-1'
}

describe('qualified refs in repository searches', () => {
  it('keeps folder workspaces outside Git searches', async () => {
    const queries = new RuntimeRepositoryRefQueries({
      resolveRepo: async () => ({ ...repo, kind: 'folder' })
    })
    expect(await queries.search('id:remote-repo', 'feature', 2, false)).toEqual({
      refs: [],
      truncated: false
    })
  })
})

describe('repository base refs', () => {
  const queriesFor = (row: Repo) =>
    new RuntimeRepositoryRefQueries({ resolveRepo: async () => row })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reports the default and remote count of a local repo', async () => {
    const local = { ...repo, connectionId: null }
    await expect(queriesFor(local).getDefault('id:remote-repo')).resolves.toEqual({
      defaultBaseRef: 'origin/main',
      remoteCount: 1
    })
  })

  it.each([
    ['a folder repo', { ...repo, kind: 'folder' as const }],
    ['an SSH repo', repo]
  ])('runs no git for %s', async (_label, row) => {
    await expect(queriesFor(row).getDefault('id:remote-repo')).resolves.toEqual({
      defaultBaseRef: null,
      remoteCount: 0
    })
    await expect(queriesFor(row).search('id:remote-repo', 'main', 20)).resolves.toMatchObject({
      refs: []
    })
    expect(getBaseRefDefault).not.toHaveBeenCalled()
    expect(searchBaseRefDetails).not.toHaveBeenCalled()
  })
})
