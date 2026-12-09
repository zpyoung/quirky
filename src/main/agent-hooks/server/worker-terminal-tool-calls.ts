import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'

const MAX_OPEN_CALLS_PER_PANE = 64
const TURN_BOUNDARY: Record<string, true> = {
  SessionStart: true,
  SessionEnd: true,
  UserPromptSubmit: true,
  Stop: true,
  StopFailure: true,
  Interrupt: true
}

type OpenCalls = {
  launchToken: string | undefined
  sessionId: string | undefined
  connectionId: string | null
  calls: Set<string>
  overflow: boolean
}

/** Keep parallel PreToolUse calls open until their own results or the lead's turn boundary. */
export class WorkerTerminalToolCalls {
  private readonly panes = new Map<string, OpenCalls>()

  observe(event: AgentHookEventPayload): void {
    if (event.isReplay || event.restoredUnconfirmed || event.providerSessionOnly) {
      return
    }
    const { paneKey, hookEventName, toolUseId, launchToken, connectionId } = event
    const sessionId = event.providerSession?.id
    let open = this.panes.get(paneKey)
    if (
      open &&
      ((launchToken && open.launchToken && launchToken !== open.launchToken) ||
        (sessionId && open.sessionId && sessionId !== open.sessionId) ||
        connectionId !== open.connectionId ||
        (event.toolAgentId === undefined &&
          hookEventName &&
          Object.hasOwn(TURN_BOUNDARY, hookEventName)))
    ) {
      this.panes.delete(paneKey)
      open = undefined
    }
    if (hookEventName === 'PreToolUse' && toolUseId) {
      if (!open) {
        open = { launchToken, sessionId, connectionId, calls: new Set(), overflow: false }
        this.panes.set(paneKey, open)
      }
      if (open.calls.size < MAX_OPEN_CALLS_PER_PANE) {
        open.calls.add(toolUseId)
      } else if (!open.calls.has(toolUseId)) {
        open.overflow = true
      }
      return
    }
    if (!open) {
      return
    }
    if ((hookEventName === 'PostToolUse' || hookEventName === 'PostToolUseFailure') && toolUseId) {
      open.calls.delete(toolUseId)
    }
    for (const settled of event.claudeSettledRequests ?? []) {
      open.calls.delete(settled.toolUseId)
    }
    if (open.calls.size === 0 && !open.overflow) {
      this.panes.delete(paneKey)
    }
  }

  hasOpen(paneKey: string): boolean {
    return this.panes.has(paneKey)
  }

  clear(paneKey?: string): void {
    if (paneKey === undefined) {
      this.panes.clear()
    } else {
      this.panes.delete(paneKey)
    }
  }
}
