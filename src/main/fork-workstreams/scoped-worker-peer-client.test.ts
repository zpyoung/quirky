import { afterEach, describe, expect, it } from 'vitest'
import { bindPeerTaskPort, peerMemberPath, routeTaskGraphEngine } from './scoped-worker-peer-client'

const peerPath = peerMemberPath('env-1', 'worktree:wt-web')

function engineOver(call: () => Promise<unknown>) {
  bindPeerTaskPort({ supportsPeerTasks: async () => true, call })
  return routeTaskGraphEngine({
    runGate: async () => {
      throw new Error('unused')
    },
    changedBetween: async () => [],
    commitsBetween: async () => [],
    listTestFiles: async () => [],
    grepFiles: async () => []
  })
}

describe('a changed-paths read on a peer member', () => {
  afterEach(() => bindPeerTaskPort(null))

  it('returns what the peer reports', async () => {
    const engine = engineOver(async () => ['src/a.ts'])

    expect(await engine.changedBetween(peerPath, 'a', 'b', ['src'])).toEqual(['src/a.ts'])
  })

  it('refuses instead of reading a failed call as nothing changed', async () => {
    const engine = engineOver(async () => {
      throw new Error('peer unreachable')
    })

    await expect(engine.changedBetween(peerPath, 'a', 'b', ['src'])).rejects.toMatchObject({
      reason: 'scoped_worker_unavailable'
    })
  })
})
