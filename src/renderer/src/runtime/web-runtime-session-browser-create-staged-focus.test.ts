import {
  CLIENT_HOSTING_CAPABILITIES,
  advertiseCapabilities,
  createBrowser,
  pageReply,
  queuedReplies,
  sessionMocks as mocks,
  snapshotReply,
  useBrowserCreateEnvironment
} from './web-runtime-session-module-mocks-fixture'
import { describe, expect, it, vi } from 'vitest'
import { peekWebSessionFocusIntent } from './web-session-focus-intent'
import { ENVIRONMENT_ID, WORKTREE_ID } from './web-runtime-session-test-harness'
import { stubRuntimeEnvironmentBridge } from './runtime-environment-bridge-fixture'

const GROUP_ID = 'client-group-1'
const STAGED_TAB_ID = 'staged-unified-tab'
const OTHER_TAB_ID = 'other-unified-tab'

const UNIFIED_TABS = [
  { id: OTHER_TAB_ID, entityId: 'other-entity', contentType: 'terminal', groupId: GROUP_ID },
  { id: STAGED_TAB_ID, entityId: 'staged-workspace', contentType: 'browser', groupId: GROUP_ID }
]

/** The strip with `visibleTabId` on screen. A fresh groups array so the guard re-evaluates. */
function stateWithVisibleTab(base: Record<string, unknown>, visibleTabId: string): typeof base {
  return {
    ...base,
    activeGroupIdByWorktree: { [WORKTREE_ID]: GROUP_ID },
    groupsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: GROUP_ID,
          worktreeId: WORKTREE_ID,
          activeTabId: visibleTabId,
          tabOrder: [OTHER_TAB_ID, STAGED_TAB_ID]
        }
      ]
    },
    unifiedTabsByWorktree: { [WORKTREE_ID]: UNIFIED_TABS }
  }
}

/**
 * Drives a create whose client-host preparation is held open, optionally switching the visible
 * tab while it is held. Returns whatever focus intent the snapshot reconcile would have seen.
 */
async function runCreateSwitchingDuringPreparation(options: {
  switchTab: boolean
}): Promise<{ hostTabId: string } | null | undefined> {
  advertiseCapabilities(CLIENT_HOSTING_CAPABILITIES)
  const base = mocks.getState()
  const stagedState = stateWithVisibleTab(base, STAGED_TAB_ID)
  const switchedState = stateWithVisibleTab(base, OTHER_TAB_ID)
  let currentState = stagedState
  mocks.getState.mockImplementation(() => currentState)

  let guardListener: ((state: typeof stagedState, previous: typeof stagedState) => void) | undefined
  mocks.subscribe.mockImplementation((listener: typeof guardListener) => {
    guardListener = listener
    return vi.fn()
  })

  let intentAtReconcile: ReturnType<typeof peekWebSessionFocusIntent> | undefined
  mocks.applyWebSessionTabsSnapshot.mockImplementation(() => {
    intentAtReconcile ??= peekWebSessionFocusIntent({ environmentId: ENVIRONMENT_ID }, WORKTREE_ID)
    return { state: 'after' }
  })

  let releasePreparation = (): void => {}
  const preparationHeld = new Promise<void>((resolve) => {
    releasePreparation = resolve
  })
  let preparationStarted = false
  stubRuntimeEnvironmentBridge({
    prepareBrowserClientHostPlacement: vi.fn().mockImplementation(async () => {
      preparationStarted = true
      await preparationHeld
      return { kind: 'client', browserHostClientId: 'browser-client-a' }
    }),
    call: queuedReplies(pageReply(), snapshotReply())
  })

  const creation = createBrowser()
  await vi.waitFor(() => expect(preparationStarted).toBe(true))
  if (options.switchTab) {
    // The user clicks another tab while the desktop host is still being prepared.
    currentState = switchedState
    guardListener?.(switchedState, stagedState)
  }
  releasePreparation()
  await creation

  return intentAtReconcile
}

describe('browser create focus intent across the client-host preparation await', () => {
  useBrowserCreateEnvironment()

  it('drops the focus intent when the user switches tabs during preparation', async () => {
    const intentAtReconcile = await runCreateSwitchingDuringPreparation({ switchTab: true })

    // A surviving intent is what makes the reconcile follow the snapshot's active tab and steal
    // the user back to the new browser tab.
    expect(intentAtReconcile).toBeNull()
  })

  it('keeps the focus intent when the user stays on the new tab', async () => {
    const intentAtReconcile = await runCreateSwitchingDuringPreparation({ switchTab: false })

    expect(intentAtReconcile).not.toBeNull()
  })
})
