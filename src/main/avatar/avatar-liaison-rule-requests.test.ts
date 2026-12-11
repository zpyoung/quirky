import { describe, expect, it, vi } from 'vitest'
import type { AvatarRule } from '../../shared/avatar/avatar-types'
import type { AvatarLiaisonRulesRequest } from '../../shared/rpc-contract/avatar-params'
import type { AvatarPresenceLease } from './avatar-hold'
import { AvatarLiaisonRuleRequests } from './avatar-liaison-rule-requests'

const RULE: AvatarRule = {
  id: 'arule_release',
  text: 'Prefer the same release window.',
  kind: 'judgment',
  scope: { kind: 'global', id: null },
  coversKinds: ['workstream-decision'],
  action: null,
  state: 'active',
  createdBy: 'user',
  createdAt: 1,
  confirmedAt: 1,
  removedAt: null
}

function lease(holderDeviceId: string, expiresAt = 120_000): AvatarPresenceLease {
  return { avatarHostId: holderDeviceId, expiresAt, holderDeviceId }
}

describe('AvatarLiaisonRuleRequests', () => {
  it('takes a rule only from the current lease holder for that request', async () => {
    let live = lease('desktop-a')
    const broker = new AvatarLiaisonRuleRequests(() => live)
    const sendA = vi.fn<(request: AvatarLiaisonRulesRequest) => void>()
    const sendB = vi.fn<(request: AvatarLiaisonRulesRequest) => void>()
    const stopA = broker.subscribe('desktop-a', sendA)
    broker.subscribe('desktop-b', sendB)

    const old = broker.read('ws_owner', RULE.id)
    const first = sendA.mock.calls[0]![0]
    live = lease('desktop-b')
    broker.reply('desktop-a', first.requestId, [RULE])
    broker.reply('desktop-b', first.requestId, [RULE])
    const read = broker.read('ws_owner', RULE.id)
    const second = sendB.mock.calls[0]![0]
    broker.reply('desktop-a', second.requestId, [])
    broker.reply('desktop-b', second.requestId, [RULE])
    await expect(read).resolves.toEqual([RULE])
    live = lease('desktop-a', 121_000)
    broker.reply('desktop-a', first.requestId, [RULE])
    stopA()
    await expect(old).resolves.toEqual([])
  })

  it('drops the read on disconnect and does not carry its answer into the next read', async () => {
    const broker = new AvatarLiaisonRuleRequests(() => lease('desktop'))
    const send = vi.fn<(request: AvatarLiaisonRulesRequest) => void>()
    const stop = broker.subscribe('desktop', send)
    const old = broker.read('ws_owner')
    const { requestId } = send.mock.calls[0]![0]
    stop()
    await expect(old).resolves.toEqual([])
    await expect(broker.read('ws_owner')).resolves.toEqual([])

    broker.subscribe('desktop', (request) => {
      broker.reply('desktop', requestId, [RULE])
      broker.reply('desktop', request.requestId, [])
    })
    await expect(broker.read('ws_owner')).resolves.toEqual([])
  })

  it('times out without authorizing from an earlier successful response', async () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn<(request: AvatarLiaisonRulesRequest) => void>()
      const broker = new AvatarLiaisonRuleRequests(() => lease('desktop'))
      broker.subscribe('desktop', send)
      const first = broker.read('ws_owner')
      broker.reply('desktop', send.mock.calls[0]![0].requestId, [RULE])
      await expect(first).resolves.toEqual([RULE])
      const timedOut = broker.read('ws_owner')
      await vi.advanceTimersByTimeAsync(2_000)
      await expect(timedOut).resolves.toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})
