import '../quirky-runtime-test-lifecycle.spec'
import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../shared/execution-host'
import type { Tab } from '../../../shared/tab-types'
import {
  HEADLESS_LEAF_ID,
  TEST_REPO_ID,
  TEST_REPO_PATH,
  TEST_WORKTREE_ID,
  makeRuntimeStoreWithWorkspaceSession,
  makeWorkspaceSessionWithHeadlessTerminal
} from '../quirky-runtime-test-fixtures.spec'
import { electronMocks, QuirkyRuntimeService } from '../quirky-runtime-test-mocks.spec'

const PREVIEW_PATH = '/tmp/worktree-a/peek.ts'
const WORKTREE = `id:${TEST_WORKTREE_ID}`

const tabBarEntry = (
  entry: Pick<Tab, 'id' | 'entityId' | 'contentType' | 'sortOrder'> & Partial<Tab>
): Tab => ({
  groupId: 'group-1',
  worktreeId: TEST_WORKTREE_ID,
  label: entry.id,
  customLabel: null,
  color: null,
  createdAt: 1,
  ...entry
})

function openWindowRuntime(ownerHostId: ExecutionHostId = 'local') {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: window routing only checks that the mocked desktop window is not destroyed.
  electronMocks.BrowserWindow.fromId.mockReturnValue({ isDestroyed: () => false } as never)
  const { runtimeStore, getSession } = makeRuntimeStoreWithWorkspaceSession(
    makeWorkspaceSessionWithHeadlessTerminal({
      unifiedTabs: {
        [TEST_WORKTREE_ID]: [
          tabBarEntry({
            id: 'terminal-entry',
            entityId: 'host-tab',
            contentType: 'terminal',
            sortOrder: 0
          }),
          tabBarEntry({
            id: 'chat-entry',
            entityId: 'session-1',
            contentType: 'agent-session',
            sortOrder: 1,
            agentSessionAgent: 'claude'
          }),
          tabBarEntry({
            id: 'preview-entry',
            entityId: PREVIEW_PATH,
            contentType: 'editor',
            sortOrder: 2,
            isPreview: true
          })
        ]
      },
      openFilesByWorktree: {
        [TEST_WORKTREE_ID]: [
          {
            filePath: PREVIEW_PATH,
            relativePath: 'peek.ts',
            worktreeId: TEST_WORKTREE_ID,
            language: 'typescript',
            isPreview: true
          }
        ]
      }
    }),
    ownerHostId
  )
  const repo = {
    id: TEST_REPO_ID,
    path: TEST_REPO_PATH,
    displayName: 'repo',
    badgeColor: 'blue',
    addedAt: 1,
    executionHostId: ownerHostId
  }
  const store = { ...runtimeStore, getRepo: () => repo, getRepos: () => [repo] }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the shared runtime spec fixture store implements every method these paths call.
  const runtime = new QuirkyRuntimeService(store as never)
  runtime.attachWindow(1)
  const saved = (id: string) =>
    getSession().unifiedTabs?.[TEST_WORKTREE_ID]?.find((tab) => tab.id === id)
  return { runtime, getSession, saved }
}

describe('tab props set through the runtime while the desktop window is open', () => {
  it.each<ExecutionHostId>(['local', 'ssh:target-1'])(
    'pins and unpins a terminal by its published row in the %s layout the window draws',
    async (hostId) => {
      const { runtime, getSession, saved } = openWindowRuntime(hostId)
      const tabId = `host-tab::${HEADLESS_LEAF_ID}`

      await runtime.setMobileSessionTabProps(WORKTREE, {
        tabId,
        isPinned: true,
        color: '#ff8800',
        viewMode: 'chat'
      })
      const pinned = { isPinned: true, color: '#ff8800', viewMode: 'chat' }
      expect(saved('terminal-entry')).toMatchObject(pinned)
      expect(getSession().tabsByWorktree[TEST_WORKTREE_ID]![0]).toMatchObject(pinned)

      await runtime.setMobileSessionTabProps(WORKTREE, { tabId, isPinned: false })
      expect(saved('terminal-entry')).toMatchObject({ ...pinned, isPinned: false })
    }
  )

  it('pins a chat by the row id it is published under', async () => {
    const { runtime, saved } = openWindowRuntime()

    await runtime.setMobileSessionTabProps(WORKTREE, {
      tabId: 'agent-session:session-1',
      isPinned: true
    })

    expect(saved('chat-entry')?.isPinned).toBe(true)
    expect(saved('terminal-entry')?.isPinned).toBeFalsy()
  })

  it('keeps a pinned preview, which the next preview would otherwise replace', async () => {
    const { runtime, saved } = openWindowRuntime()

    await runtime.setMobileSessionTabProps(WORKTREE, { tabId: 'preview-entry', isPinned: true })

    expect(saved('preview-entry')?.isPinned).toBe(true)
    expect(saved('preview-entry')?.isPreview).toBeFalsy()
  })

  it('fails instead of reporting success when no tab was pinned', async () => {
    const local = openWindowRuntime()
    await expect(
      local.runtime.setMobileSessionTabProps(WORKTREE, { tabId: 'gone', isPinned: true })
    ).rejects.toThrow('tab_not_found')

    // A paired server owns this workspace's layout, so this host cannot change it.
    const paired = openWindowRuntime('runtime:env-1')
    await expect(
      paired.runtime.setMobileSessionTabProps(WORKTREE, { tabId: 'host-tab', isPinned: true })
    ).rejects.toThrow('host_not_owned')
  })
})
