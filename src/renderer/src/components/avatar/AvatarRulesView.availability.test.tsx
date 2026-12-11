// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AVATAR_RUNTIME_CAPABILITY } from '../../../../shared/avatar/avatar-capability'
import type { AvatarRulesResult } from '../../../../shared/rpc-contract/avatar-params'
import type { RuntimeRpcResponse } from '../../../../shared/runtime-rpc-envelope'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/local-runtime-capabilities'
import AvatarRulesView from './AvatarRulesView'
import { avatarRule, avatarState } from './avatar.test-fixture'
import {
  AVATAR_POLL_MS,
  refreshAvatarState,
  resetAvatarDesktopStoreForTests
} from './use-avatar-state'

vi.mock('@/store', () => {
  const state = { repos: [], workstreamsById: {} }
  const useAppStore = (selector: (value: typeof state) => unknown) => selector(state)
  useAppStore.getState = () => state
  return { useAppStore }
})

const EMPTY_RULES: AvatarRulesResult = { rules: [], workstreamRules: [] }
const PROJECT_ID = 'project:shared-id'
const PENDING = 'Loading rules…'
const UNSUPPORTED = 'Rules aren’t available on this connection.'
const FAILED = 'Couldn’t load rules. Quirky will retry automatically.'

type Reply = RuntimeRpcResponse<unknown>

function success(result: unknown, runtimeId = 'owner-a'): Reply {
  return { id: 'reply', ok: true, result, _meta: { runtimeId } }
}

function refusal(code: string): Reply {
  return { id: 'reply', ok: false, error: { code, message: code } }
}

function catalog(project: string): AvatarRulesResult {
  return {
    rules: [
      avatarRule({
        text: `Rule from ${project}`,
        kind: 'judgment',
        action: null,
        scope: { kind: 'project', id: PROJECT_ID },
        state: 'proposed',
        coversKinds: ['ask', 'failed']
      })
    ],
    workstreamRules: [],
    projectScopeNames: { [PROJECT_ID]: project }
  }
}

function serve({
  readRules = () => success(EMPTY_RULES),
  owner = () => 'owner-a',
  getStatus = async () => ({ capabilities: [AVATAR_RUNTIME_CAPABILITY] })
}: {
  readRules?: () => Reply | Promise<Reply>
  owner?: () => string
  getStatus?: () => Promise<{ capabilities: readonly string[] }>
} = {}): void {
  vi.stubGlobal('api', {
    runtime: {
      getStatus,
      call: async ({ method }: { method: string }): Promise<Reply> => {
        switch (method) {
          case 'avatar.state':
            return success(avatarState(), owner())
          case 'avatar.rules':
            return readRules()
          case 'avatar.log':
            return success({ entries: [] }, owner())
          case 'avatar.thread':
            return success(
              {
                sessionId: 'avatar-session',
                tabId: 'avatar-tab',
                worktreeId: 'folder:avatar-home'
              },
              owner()
            )
          default:
            throw new Error(`Unexpected fixture RPC: ${method}`)
        }
      }
    }
  })
}

function expectNoCatalog(): void {
  expect(screen.queryByTestId('avatar-rules-empty')).toBeNull()
  expect(screen.queryByTestId('avatar-rule-row')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull()
}

afterEach(() => {
  cleanup()
  resetAvatarDesktopStoreForTests()
  setLocalRuntimeCapabilitiesForTests(null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('shows pending until a successful empty read and drops labels and actions on read failure', async () => {
  vi.useFakeTimers()
  const initial = Promise.withResolvers<Reply>()
  let read: Reply | Promise<Reply> = initial.promise
  serve({ readRules: () => read })
  render(<AvatarRulesView />)
  expect(screen.getByRole('status').textContent).toBe(PENDING)
  expectNoCatalog()

  await act(async () => {
    initial.resolve(success(EMPTY_RULES))
    await refreshAvatarState()
  })
  expect(screen.getByTestId('avatar-rules-empty').textContent).toMatch(/^No rules yet\./)
  expect(screen.getByTestId('avatar-rules-floor').textContent).toContain('Always comes to you')

  read = success(catalog('North checkout'))
  await act(refreshAvatarState)
  expect(screen.getByTestId('avatar-rule-scope').textContent).toBe('project: North checkout')
  expect(screen.getByRole('button', { name: 'Confirm' })).not.toBeNull()

  read = refusal('runtime_unavailable')
  await act(refreshAvatarState)
  expect(screen.getByRole('alert').textContent).toBe(FAILED)
  expectNoCatalog()

  read = success(catalog('North checkout'))
  await act(() => vi.advanceTimersByTimeAsync(AVATAR_POLL_MS))
  expect(screen.getByText('Rule from North checkout')).not.toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['method_not_found', 'forbidden', 'unauthorized'])(
  'shows unsupported on a %s Rules refusal',
  async (code) => {
    serve({ readRules: () => refusal(code) })
    render(<AvatarRulesView />)
    await act(refreshAvatarState)
    expect(screen.getByRole('status').textContent).toBe(UNSUPPORTED)
    expectNoCatalog()
  }
)

it('distinguishes a failed capability probe from a host that does not advertise Avatar', async () => {
  let fail = true
  serve({
    getStatus: async () => {
      if (fail) {
        throw new Error('Fixture connection lost')
      }
      return { capabilities: [] }
    }
  })
  render(<AvatarRulesView />)
  await act(refreshAvatarState)
  expect(screen.getByRole('alert').textContent).toBe(FAILED)
  expectNoCatalog()

  fail = false
  await act(refreshAvatarState)
  expect(screen.getByRole('status').textContent).toBe(UNSUPPORTED)
  expectNoCatalog()
})

it('hides the old scope while waiting for its replacement and never accepts a late reply from the old owner', async () => {
  let runtimeId = 'owner-a'
  let read: () => Reply | Promise<Reply> = () => success(catalog('North checkout'))
  serve({ owner: () => runtimeId, readRules: () => read() })
  render(<AvatarRulesView />)
  await act(refreshAvatarState)
  const old = screen.getByTestId('avatar-rule-row')
  const oldRow = within(old)
  fireEvent.click(oldRow.getByRole('button', { name: 'Failed' }))
  expect(oldRow.getByRole('button', { name: 'Failed' }).getAttribute('aria-pressed')).toBe('false')

  const started = Promise.withResolvers<void>()
  const delayed = Promise.withResolvers<Reply>()
  runtimeId = 'owner-b'
  read = () => {
    started.resolve()
    return delayed.promise
  }
  await act(async () => {
    void refreshAvatarState()
    await started.promise
  })
  expect(screen.getByRole('status').textContent).toBe(PENDING)
  expectNoCatalog()
  expect(old.isConnected).toBe(false)

  await act(async () => {
    delayed.resolve(success(catalog('Late North checkout')))
    await refreshAvatarState()
  })
  expect(screen.getByRole('status').textContent).toBe(PENDING)
  expectNoCatalog()

  read = () => success(catalog('South checkout'), 'owner-b')
  await act(refreshAvatarState)
  const replacement = within(screen.getByTestId('avatar-rule-row'))
  expect(replacement.getByTestId('avatar-rule-scope').textContent).toBe('project: South checkout')
  expect(replacement.getByRole('button', { name: 'Failed' }).getAttribute('aria-pressed')).toBe(
    'true'
  )
  expect(screen.queryByText(/North checkout/)).toBeNull()
})

it('does not publish a delayed Rules read after its last detail reader has been replaced', async () => {
  const started = Promise.withResolvers<void>()
  const delayed = Promise.withResolvers<Reply>()
  let runtimeId = 'owner-a'
  let read: () => Reply | Promise<Reply> = () => {
    started.resolve()
    return delayed.promise
  }
  serve({ owner: () => runtimeId, readRules: () => read() })
  const first = render(<AvatarRulesView />)
  await act(() => started.promise)
  first.unmount()
  render(<AvatarRulesView />)
  await act(async () => {
    delayed.resolve(success(catalog('Retired checkout')))
    await refreshAvatarState()
  })
  expect(screen.getByRole('status').textContent).toBe(PENDING)
  expectNoCatalog()

  runtimeId = 'owner-b'
  read = () => success(catalog('Current checkout'), runtimeId)
  await act(refreshAvatarState)
  expect(screen.getByTestId('avatar-rule-scope').textContent).toBe('project: Current checkout')
  expect(screen.queryByText(/Retired checkout/)).toBeNull()
})
