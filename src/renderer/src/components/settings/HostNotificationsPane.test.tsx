// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { HostNotificationSettings } from '../../../../shared/host-notification-settings'
import { useAppStore } from '@/store'
import { HostNotificationsPane } from './HostNotificationsPane'

vi.mock('@/runtime/runtime-rpc-client', () => ({ callRuntimeRpc: vi.fn() }))

const initial = useAppStore.getState()

function seedHosts(...ids: string[]): void {
  useAppStore.setState({
    runtimeEnvironments: ids.map((id) => ({
      id,
      name: id,
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
      runtimeId: null,
      endpoints: [
        { id: 'scratch', kind: 'websocket', label: 'Scratch', endpoint: 'ws://scratch.invalid' }
      ],
      preferredEndpointId: 'scratch'
    }))
  })
}

afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
  vi.mocked(callRuntimeRpc).mockReset()
})

function reply(enabled: boolean) {
  return { settings: { hostNotifications: { enabled, agentNeedsInput: true } } }
}

describe('selected host notification settings', () => {
  it('does not offer writes to a host from before the notification settings contract', async () => {
    seedHosts('old')
    vi.mocked(callRuntimeRpc).mockResolvedValue({ settings: {} })
    const view = render(<HostNotificationsPane environmentId="old" hostName="Old server" />)
    await view.findByText('Update Quirky on Old server to change this setting here.')
    expect(view.getByRole('switch', { name: 'Phone alerts' }).hasAttribute('disabled')).toBe(true)
    expect(view.getByRole('switch', { name: 'Agent needs input' }).hasAttribute('disabled')).toBe(
      true
    )
  })

  it('reads the new host even while the prior host is saving, and ignores that late reply', async () => {
    seedHosts('one', 'two')
    const pending = Promise.withResolvers<{
      settings: { hostNotifications: HostNotificationSettings }
    }>()
    vi.mocked(callRuntimeRpc).mockImplementation((target, method) => {
      if (method === 'settings.update') {
        return pending.promise
      }
      return Promise.resolve(reply(target.kind === 'environment' && target.environmentId === 'one'))
    })
    const view = render(<HostNotificationsPane environmentId="one" hostName="Build server" />)
    const phoneAlerts = () => view.getByRole('switch', { name: 'Phone alerts' })
    await waitFor(() => expect(phoneAlerts().getAttribute('aria-checked')).toBe('true'))
    fireEvent.click(phoneAlerts())
    expect(callRuntimeRpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: 'one' },
      'settings.update',
      { hostNotifications: { enabled: false } },
      expect.anything()
    )

    view.rerender(<HostNotificationsPane environmentId="two" hostName="Review server" />)
    await waitFor(() => expect(phoneAlerts().hasAttribute('disabled')).toBe(false))
    expect(phoneAlerts().getAttribute('aria-checked')).toBe('false')
    await act(async () => {
      pending.resolve(reply(true))
    })
    expect(phoneAlerts().getAttribute('aria-checked')).toBe('false')
    expect(view.getByRole('switch', { name: 'Agent needs input' }).hasAttribute('disabled')).toBe(
      true
    )
  })
})
