import {
  CLIENT_HOSTING_CAPABILITIES,
  advertiseCapabilities,
  createBrowser,
  pageReply,
  queuedReplies,
  sessionMocks as mocks,
  snapshotReply,
  useBrowserCreateEnvironment,
  type RuntimeCallMock
} from './web-runtime-session-module-mocks-fixture'
import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { ENVIRONMENT_ID } from './web-runtime-session-test-harness'
import { stubBrowserCreateRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

/**
 * The capability list a client that connected before the runtime upgraded still has cached: the
 * pre-upgrade build advertised browser streaming but nothing client hosting needs.
 */
const PRE_UPGRADE_CAPABILITIES = [
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
]

const CLIENT = { kind: 'client', browserHostClientId: 'browser-client-a' }

const successfulCreateCalls = (): RuntimeCallMock => queuedReplies(pageReply(), snapshotReply())

/** The last handle staging wrote — the frame the pane picks its component from. */
function lastStagedHandle(): Record<string, unknown> | undefined {
  return mocks.setRemoteBrowserPageHandle.mock.calls.at(-1)?.[1]
}

describe('browser placement against a stale capability cache', () => {
  useBrowserCreateEnvironment()

  it('consults the live placement check even when the cached catalog shows no client hosting', async () => {
    advertiseCapabilities(PRE_UPGRADE_CAPABILITIES)
    const preparePlacement = vi.fn().mockResolvedValue(CLIENT)
    const runtimeCall = successfulCreateCalls()
    stubBrowserCreateRuntimeEnvironmentBridge(runtimeCall, preparePlacement)

    await expect(createBrowser()).resolves.toBe(true)

    // Trusting the cache here pinned an upgraded pair to server placement for a whole catalog TTL.
    expect(preparePlacement).toHaveBeenCalledWith(
      expect.objectContaining({ selector: ENVIRONMENT_ID, preference: 'auto' })
    )
    expect(runtimeCall.mock.calls[0]?.[0].params).toMatchObject({
      placement: { kind: 'client', browserHostClientId: 'browser-client-a' }
    })
  })

  it('re-marks the staged pane client-hosted once the live placement outvotes the cache', async () => {
    advertiseCapabilities(PRE_UPGRADE_CAPABILITIES)
    const runtimeCall = successfulCreateCalls()
    stubBrowserCreateRuntimeEnvironmentBridge(runtimeCall, vi.fn().mockResolvedValue(CLIENT))

    await createBrowser()

    // The staged frame is minted from the cache, so without the re-mark the pane mounts the
    // streamed component and swaps only once adoption lands.
    expect(lastStagedHandle()).toMatchObject({ staged: true, stagedClientHosted: true })
    // The rewrite must keep addressing the page the create actually asked the host for; a handle
    // pointing anywhere else describes a page nothing will ever adopt. Matched against every write
    // rather than the last, because adoption rewrites the handle again with the host's own id.
    expect(mocks.setRemoteBrowserPageHandle.mock.calls.map((call) => call[1])).toContainEqual({
      environmentId: ENVIRONMENT_ID,
      remotePageId: runtimeCall.mock.calls[0]?.[0].params.page,
      staged: true,
      stagedClientHosted: true
    })
  })

  it('clears the staged client-hosted mark when the live placement answers server', async () => {
    advertiseCapabilities(CLIENT_HOSTING_CAPABILITIES)
    stubBrowserCreateRuntimeEnvironmentBridge(
      successfulCreateCalls(),
      vi.fn().mockResolvedValue({ kind: 'server' })
    )

    await createBrowser()

    expect(lastStagedHandle()).toMatchObject({ staged: true })
    expect(lastStagedHandle()?.stagedClientHosted).toBeUndefined()
  })

  it('keeps the create server-side when the live check refuses an incapable runtime', async () => {
    advertiseCapabilities(PRE_UPGRADE_CAPABILITIES)
    const preparePlacement = vi.fn().mockResolvedValue({ kind: 'server' })
    const runtimeCall = successfulCreateCalls()
    stubBrowserCreateRuntimeEnvironmentBridge(runtimeCall, preparePlacement)

    await expect(createBrowser()).resolves.toBe(true)

    expect(preparePlacement).toHaveBeenCalledOnce()
    expect(runtimeCall.mock.calls[0]?.[0].params).not.toHaveProperty('placement')
  })

  it('still skips the placement check for an explicit server request', async () => {
    advertiseCapabilities(PRE_UPGRADE_CAPABILITIES)
    const preparePlacement = vi.fn()
    stubBrowserCreateRuntimeEnvironmentBridge(successfulCreateCalls(), preparePlacement)

    await expect(createBrowser({ placementPreference: 'server' })).resolves.toBe(true)

    expect(preparePlacement).not.toHaveBeenCalled()
  })
})
