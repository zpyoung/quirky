import { act } from 'react-test-renderer'
import { beforeEach, describe, expect, it } from 'vitest'
import { mountHookAsync, type MountedHook } from '../test-support/mounted-react'
import { rpcOk } from '../test-support/rpc-test-client'
import { FakeSession } from '../transport/rpc-session-test-fake'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import { useNewWorkspaceRuntimeContext } from './use-new-workspace-runtime-context'

type RuntimeContext = ReturnType<typeof useNewWorkspaceRuntimeContext>
type PublishedState = Pick<
  RuntimeContext,
  'runtimeSettings' | 'trustedQuirkyHooks' | 'availableProviders'
>

// Keyed by repo id with a per-hook approval, the shape `ui.get` really answers.
const TRUSTED_HOOKS = { 'repo-1': { setup: { contentHash: 'sha-1', approvedAt: 1700000000000 } } }
const UI_WITH_TRUST = { ui: { trustedQuirkyHooks: TRUSTED_HOOKS } }
const SETTINGS = { defaultTuiAgent: 'codex', visibleTaskProviders: ['github', 'linear'] }

function clientWith(answer: (method: string) => RpcResponse | Promise<RpcResponse>): RpcClient {
  const client = new FakeSession('connected')
  client.sendRequest.mockImplementation(async (method: string) => answer(method))
  return client
}

/** Every prerequisite answers normally; only the two reads under test vary. */
function clientAnswering(settingsResult: unknown, uiResult: unknown): RpcClient {
  const results: Record<string, unknown> = {
    'settings.get': settingsResult,
    'ui.get': uiResult,
    'preflight.check': { glab: { installed: false } }
  }
  return clientWith((method) => rpcOk(method in results ? results[method] : { connected: false }))
}

const mountContext = (client: RpcClient) =>
  mountHookAsync((next: RpcClient) => useNewWorkspaceRuntimeContext(next, true), client)

describe('useNewWorkspaceRuntimeContext', () => {
  let hook: MountedHook<RpcClient, RuntimeContext> | null = null

  beforeEach(() => {
    hook = null
  })

  /** A second answer re-renders the live hook, so it is a host swap, not a remount. */
  async function answer(settingsResult: unknown, uiResult: unknown): Promise<PublishedState> {
    const client = clientAnswering(settingsResult, uiResult)
    if (hook) {
      await hook.rerenderAsync(client)
    } else {
      hook = await mountContext(client)
    }
    await act(async () => {})
    const { runtimeSettings, trustedQuirkyHooks, availableProviders } = hook.current
    return { runtimeSettings, trustedQuirkyHooks, availableProviders }
  }

  it('publishes other source providers while the optional Jira probe is pending', async () => {
    const jira = Promise.withResolvers<RpcResponse>()
    const results: Record<string, unknown> = {
      'settings.get': { settings: SETTINGS },
      'ui.get': UI_WITH_TRUST,
      'preflight.check': { glab: { installed: true } }
    }
    const client = clientWith((method) =>
      method === 'jira.status' ? jira.promise : rpcOk(results[method] ?? { connected: true })
    )
    const context = await mountContext(client)
    expect(context.current.availableProviders).toEqual(['github', 'linear'])
    await act(async () => jira.resolve(rpcOk({ connected: true })))
    expect(context.current.jiraConnection.connected).toBe(true)
  })

  // A null result used to throw the `settings` property read out of the effect, skipping the
  // provider commit the absent case still reached.
  it.each([
    ['null', null],
    ['absent', undefined],
    ['without a settings member', {}]
  ])('degrades a %s settings result to absent settings', async (_label, settingsResult) => {
    // Jira rides the default provider list: unlike GitLab and Linear it has no
    // availability gate here, so an absent settings result still offers it.
    expect(await answer(settingsResult, UI_WITH_TRUST)).toEqual({
      runtimeSettings: null,
      trustedQuirkyHooks: TRUSTED_HOOKS,
      availableProviders: ['github', 'jira']
    })
  })

  // Same defect on the sibling leg: `reading 'ui'` threw after the settings commit and before
  // the provider commit.
  it.each([
    ['null', null],
    ['absent', undefined],
    ['without a ui member', {}]
  ])('degrades a %s ui result to untrusted hooks', async (_label, uiResult) => {
    expect(await answer({ settings: SETTINGS }, uiResult)).toEqual({
      runtimeSettings: SETTINGS,
      trustedQuirkyHooks: {},
      availableProviders: ['github']
    })
  })

  // The blank, not just the absence of a throw: trustedQuirkyHooks gates the setup-hook approval
  // prompt in use-new-workspace-create-submit.ts, so a stale value would skip it.
  it('blanks the trust an earlier host published when the next ui result is null', async () => {
    expect((await answer({ settings: SETTINGS }, UI_WITH_TRUST)).trustedQuirkyHooks).toEqual(
      TRUSTED_HOOKS
    )
    expect((await answer({ settings: SETTINGS }, null)).trustedQuirkyHooks).toEqual({})
  })
})
