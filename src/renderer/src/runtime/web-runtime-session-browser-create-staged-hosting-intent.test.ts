import {
  CLIENT_HOSTING_CAPABILITIES,
  advertiseCapabilities,
  createBrowser,
  pageReply,
  repliesByMethod,
  sessionMocks as mocks,
  useBrowserCreateEnvironment
} from './web-runtime-session-module-mocks-fixture'
import { describe, expect, it, vi } from 'vitest'
import {
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import type { BrowserClientHostPlacementPreference } from '../../../shared/browser-client-host-placement'
import {
  restageWebRuntimeBrowserTabHostingIntent,
  type StagedWebRuntimeBrowserTab
} from './web-runtime-browser-tab-staging'
import { ENVIRONMENT_ID, WORKTREE_ID } from './web-runtime-session-test-harness'
import { stubRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

const CREATE_GROUP_ID = 'client-group-create'
const SPLIT_GROUP_ID = 'client-group-split'
const STAGED_WORKSPACE_ID = 'staged-workspace-1'

const without = (excluded: string): string[] =>
  CLIENT_HOSTING_CAPABILITIES.filter((capability) => capability !== excluded)

type HarnessState = Record<string, unknown>

/**
 * Runs a create to completion against a client-hosting-capable runtime, letting each case bend one
 * input, and hands back the handle staging wrote — the frame the pane picks its component from.
 */
async function stageHandleFor(
  options: {
    capabilities?: string[]
    deviceScope?: string
    clientHostedSetting?: boolean
    placementPreference?: BrowserClientHostPlacementPreference
    onCreateCall?: (state: HarnessState) => void
  } = {}
): Promise<Record<string, unknown>> {
  const state = mocks.getState()
  advertiseCapabilities(options.capabilities ?? CLIENT_HOSTING_CAPABILITIES)
  state.runtimeStatusByEnvironmentId.get(ENVIRONMENT_ID).status.deviceScope = options.deviceScope
  state.settings.browserClientHostedRemoteEnabled = options.clientHostedSetting

  stubRuntimeEnvironmentBridge({
    prepareBrowserClientHostPlacement: vi
      .fn()
      .mockResolvedValue({ kind: 'client', browserHostClientId: 'browser-client-a' }),
    call: repliesByMethod({
      'browser.tabCreate': () => {
        options.onCreateCall?.(state)
        return pageReply()
      }
    })
  })

  await createBrowser({
    clientTargetGroupId: CREATE_GROUP_ID,
    ...(options.placementPreference !== undefined
      ? { placementPreference: options.placementPreference }
      : {})
  })

  return mocks.setRemoteBrowserPageHandle.mock.calls[0]?.[1]
}

describe('staged client-hosting intent', () => {
  useBrowserCreateEnvironment()

  it('marks the staged handle client-hosted when the create will be', async () => {
    // Without this flag the staged frame mounts the streamed pane and adoption swaps components —
    // the remount this whole design exists to remove.
    expect(await stageHandleFor()).toMatchObject({ staged: true, stagedClientHosted: true })
  })

  // Why: without browser.tab-create-known-id.v1 the create rehomes onto the host's page id, which
  // rewrites the handle. A rewrite that forgets the mark drops the pane back to streamed mid-create.
  it('keeps the client-hosted mark when the create rehomes onto a host-minted id', async () => {
    await stageHandleFor({
      capabilities: without(BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY)
    })

    expect(mocks.setRemoteBrowserPageHandle.mock.calls.at(-1)?.[1]).toMatchObject({
      remotePageId: 'remote-browser-page-1',
      staged: true,
      stagedClientHosted: true
    })
  })

  it.each([
    {
      name: 'the caller asked for a server page',
      options: { placementPreference: 'server' as const }
    },
    {
      name: 'the host does not advertise client hosting',
      options: { capabilities: without(BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY) }
    },
    { name: 'the user turned client hosting off', options: { clientHostedSetting: false } },
    { name: 'the runtime is a mobile device', options: { deviceScope: 'mobile' } }
  ])('leaves the staged handle server-hosted when $name', async ({ options }) => {
    const handle = await stageHandleFor(options)

    expect(handle).toMatchObject({ staged: true })
    expect(handle.stagedClientHosted).toBeUndefined()
  })
})

describe('materialization wait group', () => {
  useBrowserCreateEnvironment()

  /** Group ids the create asked `hasMaterializedWebRuntimeBrowserPage` about. */
  function waitedGroupIds(): unknown[] {
    return mocks.hasMaterializedWebRuntimeBrowserPage.mock.calls.map((call) => call[4])
  }

  it('waits in the group the user dragged the staged tab into', async () => {
    await stageHandleFor({
      onCreateCall: (state) => {
        // The user splits the staged tab off while the create is still in flight.
        state.unifiedTabsByWorktree = {
          [WORKTREE_ID]: [
            {
              id: 'staged-unified-tab',
              entityId: STAGED_WORKSPACE_ID,
              contentType: 'browser',
              groupId: SPLIT_GROUP_ID
            }
          ]
        }
      }
    })

    // Waiting in CREATE_GROUP_ID would stall the create for the whole materialization window and
    // then log a "landed outside the requested group" that describes a group the user abandoned.
    expect(waitedGroupIds()).toContain(SPLIT_GROUP_ID)
    expect(waitedGroupIds()).not.toContain(CREATE_GROUP_ID)
  })

  it('falls back to the requested group while the staged tab is still there', async () => {
    await stageHandleFor()

    expect(waitedGroupIds()).toContain(CREATE_GROUP_ID)
  })
})

describe('restageWebRuntimeBrowserTabHostingIntent', () => {
  useBrowserCreateEnvironment()

  const REMOTE_PAGE_ID = 'remote-page-1'
  const STAGED: StagedWebRuntimeBrowserTab = {
    workspaceId: 'workspace-1',
    pageId: 'page-1',
    clientHosted: false
  }
  const HANDLE = { environmentId: ENVIRONMENT_ID, remotePageId: REMOTE_PAGE_ID }

  function restage(
    handle: Record<string, unknown>,
    staged: StagedWebRuntimeBrowserTab,
    clientHosted: boolean
  ): StagedWebRuntimeBrowserTab {
    mocks.getState().remoteBrowserPageHandlesByPageId[STAGED.pageId] = handle
    return restageWebRuntimeBrowserTabHostingIntent(staged, { ...HANDLE, clientHosted })
  }

  it('marks the handle client-hosted when the live placement disagrees with the prediction', () => {
    const next = restage({ ...HANDLE, staged: true }, STAGED, true)

    expect(next).toEqual({ ...STAGED, clientHosted: true })
    expect(mocks.setRemoteBrowserPageHandle).toHaveBeenCalledWith(STAGED.pageId, {
      ...HANDLE,
      staged: true,
      stagedClientHosted: true
    })
  })

  it('drops the client-hosted mark when the live placement went the other way', () => {
    const next = restage(
      { ...HANDLE, staged: true, stagedClientHosted: true },
      { ...STAGED, clientHosted: true },
      false
    )

    expect(next).toEqual({ ...STAGED, clientHosted: false })
    expect(mocks.setRemoteBrowserPageHandle).toHaveBeenCalledWith(STAGED.pageId, {
      ...HANDLE,
      staged: true
    })
  })

  it.each([
    {
      name: 'an agreeing prediction alone rather than rewriting its handle',
      handle: { ...HANDLE, staged: true },
      clientHosted: false
    },
    {
      name: 'an adopted handle alone — the snapshot owns those rows now',
      handle: HANDLE,
      clientHosted: true
    }
  ])('leaves $name', ({ handle, clientHosted }) => {
    expect(restage(handle, STAGED, clientHosted)).toBe(STAGED)
    expect(mocks.setRemoteBrowserPageHandle).not.toHaveBeenCalled()
  })
})
