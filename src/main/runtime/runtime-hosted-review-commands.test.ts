import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repo-types'

const { createMock, createStackedMock } = vi.hoisted(() => ({
  createMock: vi.fn(),
  createStackedMock: vi.fn()
}))
vi.mock('../source-control/hosted-review-creation', () => ({
  createHostedReview: createMock,
  getHostedReviewCreationEligibility: vi.fn()
}))
vi.mock('../source-control/stacked-hosted-review-creation', () => ({
  createStackedHostedReview: createStackedMock
}))

import { RuntimeHostedReviewCommands } from './runtime-hosted-review-commands'

const localRepo: Repo = {
  id: 'repo-1',
  path: '/workspace/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0,
  symlinkPaths: ['node_modules']
}
const input = {
  repoSelector: 'id:repo-1',
  provider: 'github' as const,
  base: 'main',
  title: 'Feature'
}

function commandsFor(repo: Repo): RuntimeHostedReviewCommands {
  return new RuntimeHostedReviewCommands({
    resolveRepo: async () => repo,
    resolveTarget: async () => ({ repo, repoPath: '/workspace/feature' }),
    getExecutionOptions: () => undefined,
    recordCreated: () => {}
  })
}

beforeEach(() => {
  createMock.mockReset().mockResolvedValue({ ok: false, code: 'validation', error: 'no' })
  createStackedMock.mockReset().mockResolvedValue({ ok: false, code: 'validation', error: 'no' })
})

// Why: without the shared link paths the dirty preflight counts Quirky's own symlinks as user work.
describe('hosted review creation shared link paths', () => {
  it('passes them for a local repo', async () => {
    await commandsFor(localRepo).createHostedReview(input)
    await commandsFor(localRepo).createStackedHostedReview(input)

    for (const mock of [createMock, createStackedMock]) {
      expect(mock.mock.calls[0]?.[3]).toEqual({ sharedLinkPaths: ['node_modules'] })
    }
  })

  it('reads none for an SSH repo, whose path is on the remote host', async () => {
    const repo = { ...localRepo, connectionId: 'ssh-1' }
    await commandsFor(repo).createHostedReview(input)
    await commandsFor(repo).createStackedHostedReview(input)

    expect(createMock.mock.calls[0]).toHaveLength(3)
    expect(createStackedMock.mock.calls[0]?.[3]).toEqual({})
  })
})
