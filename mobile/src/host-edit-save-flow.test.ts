import { createElement } from 'react'
import { act, type ReactTestRenderer } from 'react-test-renderer'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import EditHostScreen from '../app/h/[hostId]/edit'
import { deferredPromise } from './test-support/deferred-promise'
import { mountTreeAsync } from './test-support/mounted-react'

const dependencies = vi.hoisted(() => ({
  back: vi.fn(),
  refreshHostClient: vi.fn(),
  loadHosts: vi.fn(),
  primeHosts: vi.fn(),
  updateHostNameAndEndpoint: vi.fn(),
  hostId: 'host-1' as string | undefined
}))

vi.mock('./layout/side-safe-area', () => ({
  SideSafeArea: ({ children }: { children: unknown }) => children
}))
vi.mock('./host-screen/MobileComputerManagement', () => ({ MobileComputerManagement: () => null }))

vi.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ hostId: dependencies.hostId }),
  useRouter: () => ({ back: dependencies.back })
}))

vi.mock('./transport/host-store', () => ({
  loadHosts: dependencies.loadHosts,
  updateHostNameAndEndpoint: dependencies.updateHostNameAndEndpoint
}))

vi.mock('./transport/host-client-hooks', () => ({
  usePrimeHosts: () => dependencies.primeHosts,
  useRefreshHostClient: () => dependencies.refreshHostClient
}))

const HOST_FIXTURE = {
  id: 'host-1',
  name: 'Desk',
  endpoint: 'ws://192.168.1.10:6768',
  deviceToken: 'token',
  publicKeyB64: 'public-key',
  lastConnected: 1
}

const renderEditHostRoute = () => mountTreeAsync(createElement(EditHostScreen))

function setFieldValue(
  renderer: ReactTestRenderer,
  accessibilityLabel: 'Name' | 'Address',
  value: string
): void {
  const input = renderer.root
    .findAllByType('TextInput')
    .find((node) => node.props.accessibilityLabel === accessibilityLabel)
  if (!input) {
    throw new Error(`${accessibilityLabel} input not found`)
  }
  act(() => {
    input.props.onChangeText(value)
  })
}

function findSaveButton(renderer: ReactTestRenderer) {
  const button = renderer.root
    .findAllByType('Pressable')
    .find((node) => node.props.accessibilityLabel === 'Save host')
  if (!button) {
    throw new Error('Save button not found')
  }
  return button
}

async function pressSave(renderer: ReactTestRenderer): Promise<void> {
  const button = findSaveButton(renderer)
  await act(async () => {
    button.props.onPress()
    await Promise.resolve()
    await Promise.resolve()
  })
}

function findText(renderer: ReactTestRenderer, match: string): boolean {
  return renderer.root.findAllByType('Text').some((node) => {
    const children = node.props.children
    if (typeof children === 'string') {
      return children.includes(match)
    }
    if (Array.isArray(children)) {
      return children.join('').includes(match)
    }
    return false
  })
}

beforeEach(() => {
  dependencies.hostId = 'host-1'
  dependencies.back.mockReset()
  dependencies.refreshHostClient.mockReset()
  dependencies.loadHosts.mockReset().mockResolvedValue([HOST_FIXTURE])
  dependencies.primeHosts.mockReset()
  dependencies.updateHostNameAndEndpoint.mockReset().mockResolvedValue(undefined)
})

describe('edit host handleSave', () => {
  it('rename-only save updates only the name and does not reconnect', async () => {
    const storedEndpoint = 'wss://Desk.Example.com/%6Fruntime?route=%72ed'
    dependencies.loadHosts.mockResolvedValueOnce([{ ...HOST_FIXTURE, endpoint: storedEndpoint }])
    const renderer = await renderEditHostRoute()
    setFieldValue(renderer, 'Address', '  wss://%64esk.example.com:443  ')
    setFieldValue(renderer, 'Name', 'Home Desk')

    expect(findText(renderer, `Connects to ${storedEndpoint}`)).toBe(true)
    await pressSave(renderer)

    expect(dependencies.updateHostNameAndEndpoint).toHaveBeenCalledWith('host-1', {
      personalName: 'Home Desk'
    })
    expect(dependencies.refreshHostClient).not.toHaveBeenCalled()
    expect(dependencies.back).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['endpoint-only save updates only the endpoint', null, { endpoint: 'ws://192.168.1.20:6768' }],
    [
      'saves name and endpoint together in one call',
      'Home Desk',
      { personalName: 'Home Desk', endpoint: 'ws://192.168.1.20:6768' }
    ]
  ])('%s, then reconnects', async (_name, name, update) => {
    const renderer = await renderEditHostRoute()
    if (name) {
      setFieldValue(renderer, 'Name', name)
    }
    setFieldValue(renderer, 'Address', '192.168.1.20:6768')
    await pressSave(renderer)

    expect(dependencies.updateHostNameAndEndpoint).toHaveBeenCalledTimes(1)
    expect(dependencies.updateHostNameAndEndpoint).toHaveBeenCalledWith('host-1', update)
    expect(dependencies.refreshHostClient).toHaveBeenCalledWith('host-1')
    expect(dependencies.back).toHaveBeenCalledTimes(1)
  })

  it('navigates back without saving or reconnecting when nothing changed', async () => {
    const renderer = await renderEditHostRoute()
    await pressSave(renderer)

    expect(dependencies.updateHostNameAndEndpoint).not.toHaveBeenCalled()
    expect(dependencies.refreshHostClient).not.toHaveBeenCalled()
    expect(dependencies.back).toHaveBeenCalledTimes(1)
  })

  it('shows the error and does not navigate back or reconnect when the save rejects', async () => {
    dependencies.updateHostNameAndEndpoint.mockRejectedValueOnce(new Error('Host not found'))
    const renderer = await renderEditHostRoute()
    setFieldValue(renderer, 'Name', 'Home Desk')
    await pressSave(renderer)

    expect(findText(renderer, 'Host not found')).toBe(true)
    expect(dependencies.refreshHostClient).not.toHaveBeenCalled()
    expect(dependencies.back).not.toHaveBeenCalled()
  })

  it('still navigates back when the post-save re-prime fails', async () => {
    dependencies.loadHosts
      .mockResolvedValueOnce([HOST_FIXTURE])
      .mockRejectedValueOnce(new Error('boom'))
    const renderer = await renderEditHostRoute()
    setFieldValue(renderer, 'Name', 'Home Desk')
    await pressSave(renderer)

    expect(dependencies.primeHosts).not.toHaveBeenCalled()
    expect(dependencies.back).toHaveBeenCalledTimes(1)
  })

  it('ignores a second Save trigger while a save is already in flight', async () => {
    const save = deferredPromise<void>()
    dependencies.updateHostNameAndEndpoint.mockReturnValueOnce(save.promise)
    const renderer = await renderEditHostRoute()
    setFieldValue(renderer, 'Name', 'Home Desk')
    const button = findSaveButton(renderer)

    await act(async () => {
      button.props.onPress()
      button.props.onPress()
      await Promise.resolve()
    })
    expect(dependencies.updateHostNameAndEndpoint).toHaveBeenCalledTimes(1)

    await act(async () => {
      save.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
  })
})

describe('edit host route accessibility', () => {
  it('exposes stable accessible names for both editable fields', async () => {
    const renderer = await renderEditHostRoute()

    const inputs = renderer.root.findAllByType('TextInput')
    expect(inputs.map((input) => input.props.accessibilityLabel)).toEqual(['Name', 'Address'])
  })
})

describe('edit host load() error states', () => {
  it.each([
    [
      '"Missing host." when hostId is absent',
      () => {
        dependencies.hostId = undefined
      },
      'Missing host.'
    ],
    [
      'a not-saved message when the host is not in the loaded list',
      () => dependencies.loadHosts.mockReset().mockResolvedValue([]),
      'This host was removed from this phone.'
    ],
    [
      'the error message when loadHosts rejects',
      () => dependencies.loadHosts.mockReset().mockRejectedValue(new Error('storage unreadable')),
      'storage unreadable'
    ]
  ])('shows %s', async (_name, arrange, message) => {
    arrange()
    const renderer = await renderEditHostRoute()

    expect(findText(renderer, message)).toBe(true)
    expect(renderer.root.findAllByType('TextInput')).toHaveLength(0)
  })
})
