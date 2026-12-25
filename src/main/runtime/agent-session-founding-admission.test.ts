import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentSessionPeerOf } from '../../shared/consult/consult-peer-record'
import { openTestAgentSessionRecordStore } from './agent-session-record-store-test-harness'
import type { AgentSessionReserveRequest } from './agent-session-reservation-admission'

const NOW = 1_800_000_000_000
let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-agent-session-founding-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function request(
  sessionId: string,
  operation: string,
  foundingSeed?: AgentSessionReserveRequest['foundingSeed']
): AgentSessionReserveRequest {
  return {
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'folder'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
    expectedFence: null,
    spawnToken: 'spawn-a',
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: { callerKey: 'client-1', operationId: operation, fingerprint: 'fp' },
    now: NOW,
    ...(foundingSeed ? { foundingSeed } : {})
  }
}

const PEER_OF: AgentSessionPeerOf = {
  leadSessionId: 'lead-session',
  peerKey: 'saved:neon-id',
  peer: {
    name: 'neon',
    agent: 'omp',
    model: 'neon-2',
    effort: null,
    color: 'peer-1',
    harnessVersion: null
  },
  lastContextItemId: null,
  retiredAt: null
}

describe('commitAgentSessionFounding', () => {
  it('gives a founded chat a visible tab but a peer none, with its peerOf written atomically', async () => {
    const store = await openTestAgentSessionRecordStore(directory)

    await store.founding.commit(request('lead-session', `${NOW}-${'1'.padStart(32, '0')}`))
    await store.founding.commit(
      request('peer-session', `${NOW}-${'2'.padStart(32, '0')}`, {
        peerOf: PEER_OF,
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' }
      })
    )

    expect(store.getVisibleSessionTabIndex().sessionIds).toEqual(['lead-session'])
    expect(store.getRecord('peer-session')?.peerOf).toEqual(PEER_OF)
  })

  it('lists no chat that was founded without a tab, even the first of a profile', async () => {
    const store = await openTestAgentSessionRecordStore(directory)
    const quiet = {
      ...request('quiet-session', `${NOW}-${'1'.padStart(32, '0')}`),
      withoutTab: true as const
    }

    await store.founding.commit(quiet)
    expect(store.getVisibleSessionTabIndex()).toEqual({ present: true, sessionIds: [] })

    await store.founding.commit(request('shown-session', `${NOW}-${'2'.padStart(32, '0')}`))
    const restarted = await openTestAgentSessionRecordStore(directory)
    expect(restarted.getVisibleSessionTabIndex()).toEqual({
      present: true,
      sessionIds: ['shown-session']
    })
  })
})
