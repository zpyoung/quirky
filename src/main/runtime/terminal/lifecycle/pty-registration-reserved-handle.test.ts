import { expect, it, vi } from 'vitest'
import { HEADLESS_LEAF_ID, TEST_WORKTREE_ID } from '../../quirky-runtime-test-fixtures.spec'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/runtime-types'
import { startedMainTerminalSurfaces } from '../surface/main-terminal-surfaces'
import { surfaceRuntime } from '../surface/terminal-surface-replies.test-fixture'

it('names a new terminal by its reserved handle before anything lists it', () => {
  const { runtime } = surfaceRuntime()
  runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  const surfaces = startedMainTerminalSurfaces(runtime)
  if (!surfaces) {
    throw new Error("main's terminal list did not start")
  }
  const listed: string[] = []
  vi.spyOn(surfaces, 'terminalRegistered').mockImplementation((ptyId) => {
    listed.push(runtime.preAllocateHandleForPty(ptyId))
  })

  runtime.registerPty('pty-new', TEST_WORKTREE_ID, null, {
    tabId: 'new-tab',
    leafId: HEADLESS_LEAF_ID,
    terminalHandle: 'term_reserved'
  })

  expect(listed).toEqual(['term_reserved'])
})
