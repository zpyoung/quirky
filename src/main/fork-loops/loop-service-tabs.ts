import type { LoopErrorCode } from '../../shared/fork-loops/loop-types'
import { resolvePane } from './loop-agent-session'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopServiceRuntime } from './loop-service'
import type { LoopStore } from './loop-store'

function fail(code: LoopErrorCode, message: string): never {
  throw new LoopStoreError(code, message)
}

/** Which tab shows a loop's agent. */
export class LoopServiceTabs {
  constructor(
    private readonly deps: { store: LoopStore; runtime: LoopServiceRuntime },
    /** Starts the agent in a new tab. False while an iteration runs. */
    private readonly reopen: (loop: StoredLoop) => Promise<boolean>
  ) {}

  /** Attaches the loop to the tab hosting its agent PTY, which is where the rail renders. */
  bind(loopId: string, { tabId, paneKey }: { tabId: string; paneKey: string }): void {
    const { runtime, store } = this.deps
    if (typeof runtime.getTerminalHandleForPaneKey !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot resolve terminal panes')
    }
    const ptyId = resolvePane(runtime, paneKey)?.ptyId
    if (!ptyId || ptyId !== store.getLoop(loopId)?.ptyId || !paneKey.startsWith(`${tabId}:`)) {
      fail('loop_invalid_transition', `Pane ${paneKey} does not host loop ${loopId}'s agent`)
    }
    store.updateLoop(loopId, { tabId, paneKey, detached: false })
  }

  /**
   * Reveals the loop's background terminal in a tab and rebinds the rail to it. When that terminal
   * is gone, starts the agent in a new tab instead, so a kept-running loop stays reachable.
   */
  async open(loop: StoredLoop): Promise<void> {
    const { runtime } = this.deps
    if (typeof runtime.getTerminalHandleForPaneKey !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot reveal a background terminal')
    }
    const handle = resolvePane(runtime, loop.paneKey)?.handle
    if (!loop.paneKey || !handle) {
      if (typeof runtime.launchAgentTerminal !== 'function') {
        fail('loop_runtime_unavailable', 'The runtime cannot launch an agent terminal')
      }
      if (!(await this.reopen(loop))) {
        fail('loop_invalid_transition', `Loop ${loop.id} is mid-iteration; open it once it settles`)
      }
      return
    }
    if (typeof runtime.focusTerminal !== 'function') {
      fail('loop_runtime_unavailable', 'The runtime cannot reveal a background terminal')
    }
    const focused = await runtime.focusTerminal(handle)
    this.bind(loop.id, { tabId: focused.tabId, paneKey: loop.paneKey })
  }
}
