import { Pressable, Text } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  type AgentCliUpdate
} from '../../../src/shared/agent-cli-update'
import {
  MOBILE_HOST_UPDATES_ALLOWED_RUNTIME_CAPABILITY,
  MOBILE_HOST_UPDATES_RUNTIME_CAPABILITY
} from '../../../src/shared/mobile-runtime-capabilities'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState, RpcResponse } from '../transport/types'
import { MobileComputerManagement } from './MobileComputerManagement'

const bindings = vi.hoisted(() => ({ useHostClient: vi.fn() }))
vi.mock('../transport/host-client-hooks', () => bindings)
vi.mock('react-native', () => ({
  View: 'View',
  Text: 'Text',
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles }
}))
vi.mock('../components/BottomDrawer', () => ({ BottomDrawer: () => null }))
vi.mock('./MobileComputerAppUpdate', () => ({ MobileComputerAppUpdate: () => null }))
vi.mock('./MobileManagedServerUpdates', () => ({ MobileManagedServerUpdates: () => null }))
vi.mock('./MobileProjectAdmission', () => ({ MobileProjectAdmission: () => null }))
vi.mock('./MobileHostToolControl', () => ({ MobileHostToolControl: () => null }))

const capabilities = [
  AGENT_CLI_UPDATE_RUNTIME_CAPABILITY,
  MOBILE_HOST_UPDATES_RUNTIME_CAPABILITY,
  MOBILE_HOST_UPDATES_ALLOWED_RUNTIME_CAPABILITY
]
const studioOffer: AgentCliUpdate = {
  agent: 'grok',
  installedVersion: '1.0.0',
  latestVersion: '2.0.0',
  action: { kind: 'update' }
}
const travelOffer: AgentCliUpdate = {
  agent: 'codex',
  installedVersion: '3.0.0',
  latestVersion: '4.0.0',
  action: { kind: 'instructions', url: 'https://developers.openai.com/codex/cli/' }
}

function reply(runtimeId: string, updates: readonly AgentCliUpdate[]): RpcResponse {
  return { id: 'reply', ok: true, result: { updates, updating: null }, _meta: { runtimeId } }
}

function hostClient(runtimeId: string, offer: AgentCliUpdate) {
  const sendRequest = vi.fn<RpcClient['sendRequest']>(async (method, params, options) => {
    if (method !== 'agentCliUpdate.check' || params !== undefined || options?.envelope) {
      throw new Error('Not an untargeted read on the selected pairing')
    }
    return reply(runtimeId, [offer])
  })
  const connection: { state: ConnectionState } = { state: 'connected' }
  return { ...connection, client: { sendRequest }, clientId: runtimeId, sendRequest }
}

let view: ReactTestRenderer | undefined

async function show(hostId: string, name: string, hostCapabilities = capabilities) {
  const screen = (
    <MobileComputerManagement
      hostId={hostId}
      name={name}
      version="1.0.0"
      capabilities={hostCapabilities}
    />
  )
  await act(async () => {
    if (view) {
      view.update(screen)
    } else {
      view = create(screen)
    }
  })
}

function texts(): string[] {
  return (view?.root.findAllByType(Text) ?? []).map(({ props }) =>
    Array.isArray(props.children) ? props.children.join('') : String(props.children)
  )
}

async function check() {
  const button = view?.root.findByType(Pressable)
  expect(button?.findByType(Text).props.children).toBe('Check agent CLI updates')
  await act(async () => button?.props.onPress())
}

afterEach(async () => {
  await act(async () => view?.unmount())
  view = undefined
  bindings.useHostClient.mockReset()
})

it('shows distinct read-only offers for two paired hosts and drops a late response after switching owners', async () => {
  const studio = hostClient('studio-runtime', studioOffer)
  const travel = hostClient('travel-runtime', travelOffer)
  bindings.useHostClient.mockImplementation((id: string) => (id === 'studio' ? studio : travel))
  await show('studio', 'Studio')
  await check()
  expect(texts()).toEqual(
    expect.arrayContaining([
      'Agent CLI updates on Studio',
      'Grok',
      '1.0.0 → 2.0.0',
      'Install agent updates on Studio.'
    ])
  )
  expect(view?.root.findAllByType(Pressable)).toHaveLength(1)

  const late = Promise.withResolvers<RpcResponse>()
  studio.sendRequest.mockReturnValueOnce(late.promise)
  await check()
  await show('travel', 'Travel')
  await check()
  await act(async () => late.resolve(reply('studio-runtime', [studioOffer])))
  expect(texts()).toEqual(
    expect.arrayContaining([
      'Agent CLI updates on Travel',
      'Codex',
      '3.0.0 → 4.0.0',
      'Install agent updates on Travel.'
    ])
  )
  expect(texts()).not.toContain('1.0.0 → 2.0.0')
  expect(view?.root.findAllByType(Pressable)).toHaveLength(1)
})

it('never substitutes another host or an empty list when the selected owner cannot answer', async () => {
  const studio = hostClient('studio-runtime', studioOffer)
  const travel = hostClient('travel-runtime', travelOffer)
  bindings.useHostClient.mockImplementation((id: string) => (id === 'studio' ? studio : travel))
  await show('studio', 'Studio')
  await check()
  expect(texts()).toContain('1.0.0 → 2.0.0')
  studio.sendRequest.mockRejectedValueOnce(new Error('Connection interrupted'))
  await check()
  expect(texts()).toContain('Could not check agent CLI updates on Studio.')
  expect(texts()).not.toContain('1.0.0 → 2.0.0')
  expect(texts()).not.toContain('No agent CLI updates found.')

  studio.state = 'disconnected'
  await show('studio', 'Studio')
  expect(texts()).toEqual(['Connect to manage projects and updates.'])
  expect(view?.root.findAllByType(Pressable)).toHaveLength(0)

  studio.state = 'connected'
  await show('studio', 'Studio', capabilities.slice(1))
  expect(texts()).not.toContain('Agent CLI updates on Studio')
  expect(texts()).not.toContain('No agent CLI updates found.')
  expect(view?.root.findAllByType(Pressable)).toHaveLength(0)
  expect(studio.sendRequest).toHaveBeenCalledTimes(2)
  expect(travel.sendRequest).not.toHaveBeenCalled()
})
