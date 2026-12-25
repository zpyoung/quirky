import { terminalInputStatus } from '../runtime/runtime-hook-agent-row-selection'
import { LOOP_USER_IDLE_MS } from './input-attribution'
import { abortableSleep, DEFAULT_POLL_MS, resolvePane } from './loop-agent-session'
import type { LoopAgentStatusRow, LoopDriverDeps } from './loop-driver-types'

export type AgentActivity = 'idle' | 'working' | 'awaiting-user'

type PaneActivityDeps = Pick<LoopDriverDeps, 'runtime' | 'inputAttribution'>

/** Whether the user typed into the loop's pane within the idle window. */
export function isUserTyping(deps: PaneActivityDeps, paneKey: string | null): boolean {
  const pane = resolvePane(deps.runtime, paneKey)
  return pane !== null && !deps.inputAttribution.userIdleFor(pane.ptyId, LOOP_USER_IDLE_MS)
}

/**
 * Whether the row reports a dialog only the user can answer, however old it is: the runtime drops
 * the row after 30 minutes, when the dialog can still be open. A restored row may describe a prompt
 * answered while Quirky was closed, so it proves nothing.
 */
function showsLivePrompt(row: LoopAgentStatusRow): boolean {
  return (
    !row.providerSessionOnly &&
    !row.restoredUnconfirmed &&
    (row.state === 'waiting' || row.state === 'blocked') &&
    (Boolean(row.interactivePrompt) || terminalInputStatus(row) === 'permission')
  )
}

/** Claude posts no hook for No or Esc, so the user's input and the screen show the prompt closed. */
function isPromptDismissed(
  deps: PaneActivityDeps,
  ptyId: string,
  row: LoopAgentStatusRow
): boolean {
  const { runtime, inputAttribution } = deps
  const { agentType, receivedAt } = row
  return (
    receivedAt !== undefined &&
    // the hook precedes the dialog's first paint, so the screen alone could be too early
    inputAttribution.userInputSince?.(ptyId, receivedAt) === true &&
    inputAttribution.userIdleFor(ptyId, LOOP_USER_IDLE_MS) &&
    runtime.releaseDismissedClaudeDialog?.(ptyId, { agentType, receivedAt }) === true
  )
}

/** What the agent in the loop's pane is doing, as far as it bears on writing the next prompt. */
export function readAgentActivity(deps: PaneActivityDeps, paneKey: string | null): AgentActivity {
  const read = deps.runtime.getAgentStatusRowsForPane
  if (paneKey === null || typeof read !== 'function') {
    return 'idle'
  }
  const rows = read.call(deps.runtime, paneKey)
  if (rows.some((row) => row.state === 'working')) {
    return 'working'
  }
  const prompts = rows.filter(showsLivePrompt)
  // a prompt row left by a dead agent must not hold back its relaunch
  const pane = prompts.length > 0 ? resolvePane(deps.runtime, paneKey) : null
  return pane !== null && prompts.some((row) => !isPromptDismissed(deps, pane.ptyId, row))
    ? 'awaiting-user'
    : 'idle'
}

/**
 * Polls until neither the user nor the agent is active; false when the signal or `stopped` aborts.
 * `onActivity` hears each reading of the agent.
 */
export async function waitForInputIdle(
  deps: PaneActivityDeps & Pick<LoopDriverDeps, 'sleep' | 'pollMs'>,
  paneKey: string | null,
  signal: AbortSignal,
  stopped: () => boolean,
  onActivity: (activity: AgentActivity) => void
): Promise<boolean> {
  while (!signal.aborted && !stopped()) {
    const activity = readAgentActivity(deps, paneKey)
    onActivity(activity)
    if (activity === 'idle' && !isUserTyping(deps, paneKey)) {
      return true
    }
    await (deps.sleep ?? abortableSleep)(deps.pollMs ?? DEFAULT_POLL_MS, signal)
  }
  return false
}
