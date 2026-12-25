import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import * as relayConnection from '../provider-relay/connect-provider-relay-channel'
import { openStructuredProviderRelay } from './structured-provider-relay'

afterEach(() => vi.restoreAllMocks())

it.each([
  { name: 'offers the background service to a chat without limits', bounds: {}, asked: 1 },
  {
    name: 'never starts a chat with a limit there, where nothing would stop it after a crash',
    bounds: { launchBounds: { v: 1, activeMs: 60_000 } },
    asked: 0
  },
  {
    name: 'nor one whose limits a newer version wrote',
    bounds: { launchBounds: { v: 2 } },
    asked: 0
  }
])('$name', async ({ bounds, asked }) => {
  const connect = vi.spyOn(relayConnection, 'connectProviderRelayChannel').mockResolvedValue(null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a first start reads only the record's limits and that it has no owner.
  const record = { lease: { ownerProcess: null }, ...bounds } as AgentSessionRecord
  const open = openStructuredProviderRelay({
    getRecord: () => record,
    transitionHandoff: vi.fn()
  })

  const placement = await open(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a refused start reads only the chat's ID.
    { identity: { sessionId: 'session-1' }, fence: 1, spawnToken: 'spawn-1' } as never,
    { command: 'claude', args: [], cwd: '/work/repo', env: {} }
  )

  expect(placement).toBeNull()
  expect(connect).toHaveBeenCalledTimes(asked)
})
