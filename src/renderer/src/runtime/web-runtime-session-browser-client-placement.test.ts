import {
  CLIENT_HOSTING_CAPABILITIES,
  advertiseCapabilities,
  calledMethods,
  createBrowser,
  pageReply,
  queuedReplies,
  sessionMocks as mocks,
  snapshotReply,
  useBrowserCreateEnvironment,
  type RuntimeCallMock
} from './web-runtime-session-module-mocks-fixture'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ENVIRONMENT_ID } from './web-runtime-session-test-harness'
import { stubRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

const CLIENT = { kind: 'client', browserHostClientId: 'browser-client-a' }

const successfulCreateCalls = (): RuntimeCallMock => queuedReplies(pageReply(), snapshotReply())

function stubRuntimeApi(
  preparePlacement: ReturnType<typeof vi.fn>,
  runtimeCall: ReturnType<typeof vi.fn> = successfulCreateCalls()
): void {
  stubRuntimeEnvironmentBridge({
    prepareBrowserClientHostPlacement: preparePlacement,
    call: runtimeCall
  })
}

describe('web runtime browser client placement', () => {
  useBrowserCreateEnvironment()
  beforeEach(() => advertiseCapabilities(CLIENT_HOSTING_CAPABILITIES))

  it('prepares the exact desktop host before requesting client placement', async () => {
    const preparePlacement = vi.fn().mockResolvedValue(CLIENT)
    const runtimeCall = successfulCreateCalls()
    stubRuntimeApi(preparePlacement, runtimeCall)

    await expect(createBrowser()).resolves.toBe(true)

    expect(preparePlacement).toHaveBeenCalledWith(
      expect.objectContaining({ selector: ENVIRONMENT_ID, preference: 'auto' })
    )
    expect(runtimeCall.mock.calls[0]?.[0].params).toMatchObject({
      placement: { kind: 'client', browserHostClientId: 'browser-client-a' }
    })
    expect(preparePlacement.mock.invocationCallOrder[0]).toBeLessThan(
      runtimeCall.mock.invocationCallOrder[0]!
    )
  })

  it('omits placement when fresh preparation selects the legacy server path', async () => {
    const runtimeCall = successfulCreateCalls()
    stubRuntimeApi(vi.fn().mockResolvedValue({ kind: 'server' }), runtimeCall)

    await expect(createBrowser()).resolves.toBe(true)

    expect(runtimeCall.mock.calls[0]?.[0].params).not.toHaveProperty('placement')
  })

  it('does not prepare or publish placement for an explicit server request', async () => {
    const preparePlacement = vi.fn()
    const runtimeCall = successfulCreateCalls()
    stubRuntimeApi(preparePlacement, runtimeCall)

    await expect(createBrowser({ placementPreference: 'server' })).resolves.toBe(true)

    expect(preparePlacement).not.toHaveBeenCalled()
    expect(runtimeCall.mock.calls[0]?.[0].params).not.toHaveProperty('placement')
  })

  it('surfaces preparation failure before browser.tabCreate without server fallback', async () => {
    const cause = new Error('browser_client_host_runtime_not_ready')
    const runtimeCall = vi.fn()
    stubRuntimeApi(vi.fn().mockRejectedValue(cause), runtimeCall)

    const creation = createBrowser()
    await expect(creation).rejects.toThrow(
      "Couldn't start the remote browser on this desktop. Check the paired connection and try again."
    )
    await expect(creation).rejects.toMatchObject({ cause })
    expect(runtimeCall).not.toHaveBeenCalled()
  })

  it('waits for the acknowledged client page to reach the renderer store', async () => {
    const runtimeCall = successfulCreateCalls()
    stubRuntimeApi(vi.fn().mockResolvedValue(CLIENT), runtimeCall)
    let currentState = { ...mocks.getState(), materialized: false }
    let publishStoreState: ((state: typeof currentState) => void) | undefined
    const unsubscribe = vi.fn()
    mocks.getState.mockImplementation(() => currentState)
    mocks.subscribe.mockImplementation((listener: (state: typeof currentState) => void) => {
      publishStoreState = listener
      return unsubscribe
    })
    mocks.hasMaterializedWebRuntimeBrowserPage.mockImplementation(
      (state: typeof currentState) => state.materialized
    )

    const creation = createBrowser({ focusOnCreate: false })
    await vi.waitFor(() => expect(publishStoreState).toBeTypeOf('function'))
    currentState = { ...currentState, materialized: true }
    publishStoreState?.(currentState)

    await expect(creation).resolves.toBe(true)
    expect(unsubscribe).toHaveBeenCalledOnce()
    expect(calledMethods(runtimeCall)).toEqual(['browser.tabCreate', 'session.tabs.list'])
  })
})
