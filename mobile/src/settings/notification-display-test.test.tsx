import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import { mountTreeAsync } from '../test-support/mounted-react'
import { NotificationDisplayTest } from './notification-display-test'

const mocks = vi.hoisted(() => ({
  loadHosts: vi.fn(),
  clients: [] as { state: string; client: { sendRequest: ReturnType<typeof vi.fn> } }[]
}))
vi.mock('../transport/host-store', () => ({ loadHostCatalog: mocks.loadHosts }))
vi.mock('../transport/use-all-host-clients', () => ({ useAllHostClients: () => mocks.clients }))

let renderer: ReactTestRenderer
beforeEach(() => {
  mocks.loadHosts.mockReset().mockResolvedValue([{ id: 'first' }, { id: 'second' }])
  mocks.clients = []
})

function connect(...sends: ReturnType<typeof vi.fn>[]) {
  mocks.clients = sends.map((sendRequest) => ({ state: 'connected', client: { sendRequest } }))
}

async function send() {
  renderer = await mountTreeAsync(
    createElement(NotificationDisplayTest, { onTroubleshoot: vi.fn() })
  )
  await act(async () => renderer.root.findAllByType('Pressable')[0].props.onPress())
}

const text = () => JSON.stringify(renderer.toJSON())

it.each([
  { ok: false, error: { code: 'method_not_found' } },
  { ok: false, error: { code: 'forbidden' } },
  { ok: true, result: { accepted: false, reason: 'not_registered' } }
])('tries the next desktop after a definitive non-delivery response %j', async (response) => {
  const second = vi.fn().mockResolvedValue({ ok: true, result: { accepted: true } })
  const third = vi.fn()
  connect(vi.fn().mockResolvedValue(response), second, third)
  await send()
  expect(second).toHaveBeenCalledExactlyOnceWith('notifications.testPush', null, {
    timeoutMs: 20000,
    failWhenDisconnected: true
  })
  expect(third).not.toHaveBeenCalled()
  expect(text()).toContain('Accepted by Quirky’s push service')
})

it('does not try another desktop after an uncertain transport failure', async () => {
  const second = vi.fn()
  connect(vi.fn().mockRejectedValue(new Error('timeout')), second)
  await send()
  expect(second).not.toHaveBeenCalled()
  expect(text()).toContain('timeout')
})

it('explains when every desktop needs registration or an update', async () => {
  connect(
    vi.fn().mockResolvedValue({ ok: true, result: { accepted: false, reason: 'not_registered' } }),
    vi.fn().mockResolvedValue({ ok: false, error: { code: 'method_not_found' } })
  )
  await send()
  expect(text()).toContain('Reconnect to register this phone')
})

it.each([false, true])('explains missing pairing or connection (paired=%s)', async (paired) => {
  if (!paired) {
    mocks.loadHosts.mockResolvedValue([])
  }
  await send()
  expect(text()).toContain(paired ? 'Connect a desktop' : 'Pair a desktop')
})
