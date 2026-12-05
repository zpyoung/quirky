import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { bindAvatarStores } from '../runtime/rpc/methods/avatar'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { avatarHoldFor, createAvatarAuthority } from './avatar-authority'
import { AvatarDatabase } from './avatar-database'
import { setAvatarSessionIdProvider } from './avatar-session-identity'
import { createAvatarStores } from './avatar-stores'

// the production dispatcher, admission and avatar handlers, without loading every other method
vi.mock('../runtime/rpc/methods', async () => ({
  ALL_RPC_METHODS: (await import('../runtime/rpc/methods/avatar')).AVATAR_METHODS
}))

const AVATAR_SESSION_ID = 'agent-session-0123456789abcdef0123456789abcdef'

function createWiring() {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: avatar.log and admission read only getRuntimeId; the other services are never reached.
  const runtime = { getRuntimeId: () => 'runtime-test' } as QuirkyRuntimeService
  const stores = createAvatarStores(new AvatarDatabase(':memory:'))
  bindAvatarStores(runtime, stores)
  stores.log.append({ kind: 'up', target: null, body: { marker: 'wiring' } })
  const session = {
    currentSessionId: (): string | null => AVATAR_SESSION_ID,
    currentTurn: () => null
  }
  const { gate } = createAvatarAuthority({
    runtime,
    stores,
    userDataPath: '/nonexistent/avatar-wiring-test',
    session,
    hold: avatarHoldFor(runtime).port
  })
  setAvatarSessionIdProvider(() => session.currentSessionId())
  return { runtime, gate }
}

describe('avatar wiring: gate dispatch against the RPC boundary', () => {
  afterEach(() => {
    setAvatarSessionIdProvider(null)
  })

  it("admits the gate's in-process dispatch as the registered avatar and reaches the method", async () => {
    const { gate } = createWiring()

    const { result } = await gate.invoke(AVATAR_SESSION_ID, { verb: 'avatar.log', args: {} })

    expect(result).toMatchObject({
      entries: expect.arrayContaining([expect.objectContaining({ body: { marker: 'wiring' } })])
    })
  })

  it("refuses the same method over a socket when the request names the avatar's session", async () => {
    const { runtime } = createWiring()
    const socket = new RpcDispatcher({ runtime })
    const request = { id: 'rpc_1', authToken: 'token', method: 'avatar.log', params: {} }

    const claimed = await socket.dispatch({
      ...request,
      caller: { agentSessionId: AVATAR_SESSION_ID }
    })
    const unclaimed = await socket.dispatch(request)

    expect(claimed).toMatchObject({ ok: false, error: { code: 'caller_not_allowed' } })
    expect(unclaimed).toMatchObject({ ok: true })
  })
})
