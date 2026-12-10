// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { TerminalLimitStatus } from '../../../../shared/terminal-limit-policy'
import { TerminalLimitSetting } from './TerminalLimitSetting'
import { SettingsHostScopeProvider } from './settings-host-scope-context'

const { store, callRuntimeRpc, supports, isFenceCurrent } = vi.hoisted(() => ({
  store: {
    settingsSearchQuery: '',
    runtimeEnvironments: [
      { id: 'new', pairingRevision: 7 },
      { id: 'old', pairingRevision: 8 }
    ],
    runtimeStatusByEnvironmentId: new Map([
      ['new', { contact: { verdict: 'live' } }],
      ['old', { contact: { verdict: 'live' } }]
    ])
  },
  callRuntimeRpc: vi.fn(),
  supports: vi.fn(async (id: string) => id !== 'old'),
  isFenceCurrent: vi.fn(() => true)
}))

vi.mock('@/store', () => ({
  useAppStore: (select: (state: typeof store) => unknown) => select(store)
}))
vi.mock('@/store/slices/runtime-status', () => ({
  getRuntimeEnvironmentConnectionGeneration: () => 1
}))
vi.mock('@/store/host-catalog-fencing', () => ({
  captureHostIdentityFence: () => ({ pairingRevision: 7 }),
  isHostIdentityFenceCurrent: isFenceCurrent
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc,
  runtimeEnvironmentSupportsCapability: supports
}))

let container: HTMLDivElement
let root: Root

const status: TerminalLimitStatus = {
  maxTerminals: 64,
  systemPtyLimit: 127,
  source: 'default',
  editable: true,
  savedUnreadable: false,
  daemonNonce: 'current-daemon'
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  callRuntimeRpc.mockReset().mockResolvedValue(status)
  supports.mockClear()
  isFenceCurrent.mockReturnValue(true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(target: RuntimeClientTarget): Promise<HTMLInputElement> {
  await act(async () => {
    root.render(
      <SettingsHostScopeProvider value={{ scope: { target, available: true }, hostName: null }}>
        <TerminalLimitSetting />
      </SettingsHostScopeProvider>
    )
  })
  const input = container.querySelector('input')
  if (!input) {
    throw new Error('terminal limit input missing')
  }
  return input
}

function enterLimit(input: HTMLInputElement, value: string): void {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  act(() => {
    setValue?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function save(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

it('does not send the new RPC to a paired host without the capability', async () => {
  const input = await render({ kind: 'environment', environmentId: 'old' })
  expect(input.disabled).toBe(true)
  expect(container.textContent).toContain('does not support changing the terminal limit')
  expect(callRuntimeRpc).not.toHaveBeenCalled()
})

it('saves a valid value only to the selected paired host, and never commits a stale host draft', async () => {
  const target = { kind: 'environment', environmentId: 'new' } as const
  const input = await render(target)
  expect(input.value).toBe('64')
  enterLimit(input, '128')
  await save(input)
  expect(callRuntimeRpc).toHaveBeenCalledTimes(1)
  expect(input.getAttribute('aria-invalid')).toBe('true')

  enterLimit(input, '22')
  callRuntimeRpc.mockResolvedValueOnce({ ...status, maxTerminals: 22, source: 'saved' })
  await save(input)
  expect(callRuntimeRpc).toHaveBeenLastCalledWith(
    target,
    'terminalDaemon.setLimit',
    { maxTerminals: 22, daemonNonce: status.daemonNonce },
    expect.objectContaining({ expectedEnvironmentPairingRevision: 7 })
  )
  expect(input.value).toBe('22')

  enterLimit(input, '23')
  isFenceCurrent.mockReturnValue(false)
  await save(input)
  expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
  expect(container.textContent).toContain('Could not confirm the terminal limit')
})

it('ignores an outstanding read after the host picker moves away', async () => {
  const late = Promise.withResolvers<TerminalLimitStatus>()
  callRuntimeRpc.mockReturnValueOnce(late.promise)
  await render({ kind: 'environment', environmentId: 'new' })
  const input = await render({ kind: 'environment', environmentId: 'old' })
  await act(async () => late.resolve(status))
  expect(input.disabled).toBe(true)
  expect(input.value).toBe('')
})
