import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../transport/rpc-client'

// The transport is the seam: the hook and the read under it run as shipped.
const settings = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('../transport/settings-read-operations', () => ({
  optionalSettingsRead: {
    request: settings.request,
    interpret: (reply: unknown) => reply
  }
}))

import { useMobileChatWorkDetail } from './use-mobile-chat-work-detail'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only hands the client to the mocked settings read.
const client = {} as RpcClient
let seen: ReturnType<typeof useMobileChatWorkDetail> | 'unmounted' = 'unmounted'

function Probe({ connected }: { connected: boolean }): null {
  seen = useMobileChatWorkDetail({ client, connected, sessionKey: 'chat-1' })
  return null
}

describe('useMobileChatWorkDetail', () => {
  let renderer: ReactTestRenderer | null = null
  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    settings.request.mockReset()
  })

  async function connect(connected: boolean): Promise<void> {
    await act(async () => {
      if (renderer) {
        renderer.update(createElement(Probe, { connected }))
      } else {
        renderer = create(createElement(Probe, { connected }))
      }
    })
  }

  it("keeps the host's Detailed when the read after a reconnect times out", async () => {
    settings.request.mockResolvedValueOnce({
      accepted: true,
      value: { nativeChatWorkDetail: 'detailed' }
    })
    await connect(true)
    expect(seen).toBe('detailed')

    settings.request.mockRejectedValueOnce(new Error('timed out'))
    await connect(false)
    await connect(true)
    expect(settings.request).toHaveBeenCalledTimes(2)
    expect(seen).toBe('detailed')
  })

  it('falls back to the phone default when the host answers without the setting', async () => {
    settings.request.mockResolvedValueOnce({
      accepted: true,
      value: { nativeChatWorkDetail: 'detailed' }
    })
    await connect(true)
    settings.request.mockResolvedValueOnce({ accepted: true, value: {} })
    await connect(false)
    await connect(true)
    expect(seen).toBeNull()
  })
})
