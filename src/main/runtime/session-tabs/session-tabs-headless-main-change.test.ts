// A windowless server (quirky serve, quirkyd): a change main makes to its own layout reaches a
// subscribed phone, with no window to republish rows. Rows there are rebuilt from the saved layout
// main writes (mobile-session-hydration.ts), not by A2's merge, which needs a window publication.
import { describe, expect, it, vi } from 'vitest'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../shared/runtime-types'
import type { RuntimeMobileSessionTabsResult } from '../../../shared/runtime-session-contracts'
import { TEST_WORKTREE_ID } from '../quirky-runtime-test-fixtures.spec'
import {
  SURFACE_TAB_ID,
  surfaceRuntime
} from '../terminal/surface/terminal-surface-replies.test-fixture'

describe('session.tabs on a windowless server', () => {
  it("a tab main renames reaches a subscribed phone's rows", async () => {
    vi.useFakeTimers()
    try {
      const { runtime } = surfaceRuntime()
      runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
      await runtime.listMobileSessionTabs(`id:${TEST_WORKTREE_ID}`)
      const seen: RuntimeMobileSessionTabsResult[] = []
      runtime.onMobileSessionTabsChanged((snapshot) => {
        seen.push(snapshot)
      })

      await runtime.applyLayoutCommand({
        type: 'renameTab',
        workspace: TEST_WORKTREE_ID,
        tabId: SURFACE_TAB_ID,
        kind: 'custom',
        title: 'Build'
      })
      await vi.runAllTimersAsync()

      // Pushed by main on its own, before any phone asks again.
      expect(seen.at(-1)?.tabs.map((tab) => tab.title)).toEqual(['Build', 'Build'])
      const listed = await runtime.listMobileSessionTabs(`id:${TEST_WORKTREE_ID}`)
      expect(listed.tabs.map((tab) => tab.title)).toEqual(['Build', 'Build'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a file main opens in the background reaches them too', async () => {
    vi.useFakeTimers()
    try {
      const { runtime } = surfaceRuntime()
      runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
      const before = await runtime.listMobileSessionTabs(`id:${TEST_WORKTREE_ID}`)
      const seen: RuntimeMobileSessionTabsResult[] = []
      runtime.onMobileSessionTabsChanged((snapshot) => {
        seen.push(snapshot)
      })

      const file = { filePath: '/tmp/worktree-a/a.ts', relativePath: 'a.ts' }
      await runtime.openEditorTabInBackground(TEST_WORKTREE_ID, file, 'asked-tab')
      await vi.runAllTimersAsync()

      const titles = [...before.tabs.map((tab) => tab.title), 'a.ts']
      expect(seen.at(-1)?.tabs.map((tab) => tab.title)).toEqual(titles)
      const listed = await runtime.listMobileSessionTabs(`id:${TEST_WORKTREE_ID}`)
      expect(listed.tabs.map((tab) => tab.title)).toEqual(titles)
    } finally {
      vi.useRealTimers()
    }
  })
})
