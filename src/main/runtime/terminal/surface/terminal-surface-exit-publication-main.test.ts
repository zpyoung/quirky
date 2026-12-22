import { describe, expect, it } from 'vitest'
import { HEADLESS_LEAF_ID, TEST_WORKTREE_ID } from '../../quirky-runtime-test-fixtures.spec'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/runtime-types'
import { surfaceRuntime } from './terminal-surface-replies.test-fixture'

describe("an intentional stop of main's pane on a server with no window", () => {
  it('publishes the pane as waiting for a terminal and keeps the record exited', async () => {
    let hostLists = ['pty-a', 'pty-b']
    const { runtime } = surfaceRuntime({ hostLists: () => hostLists })
    runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
    const paneStatus = async (): Promise<string | undefined> => {
      const listed = await runtime.listMobileSessionTabs(`id:${TEST_WORKTREE_ID}`)
      const row = listed.tabs.find(
        (tab) => tab.type === 'terminal' && tab.leafId === HEADLESS_LEAF_ID
      )
      return row?.type === 'terminal' ? row.status : undefined
    }
    expect(await paneStatus()).toBe('ready')
    // a subscribed client makes the exit publish while the exit is still being applied
    const unsubscribe = runtime.onMobileSessionTabsChanged(() => {}, 'paired-client')

    // the host drops a stopped terminal from its list, which every listing reads
    hostLists = ['pty-b']
    runtime.intentionalPtyStops.mark('pty-a', 'reversible', null)
    runtime.onPtyExit('pty-a', -1, undefined, { providerExitObserved: true })

    expect(await paneStatus()).toBe('pending-handle')
    await expect(runtime.waitForPtyExitRecord('pty-a', 0)).resolves.toBe(true)
    unsubscribe()
  })
})
