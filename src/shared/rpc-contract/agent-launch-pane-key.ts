import { z } from 'zod'
import { parsePaneKey } from '../stable-pane-id'
import { isValidHostTerminalTabId } from '../terminal-tab-id'
import { TerminalTabIdParam } from './agent-session-params'

/** A reserved launch pane the host can adopt without changing its identity. */
export const AgentLaunchPaneKey = z.string().refine((value) => {
  const pane = parsePaneKey(value)
  return (
    pane !== null &&
    pane.tabId === pane.tabId.trim() &&
    TerminalTabIdParam.safeParse(pane.tabId).success &&
    isValidHostTerminalTabId(pane.tabId)
  )
}, 'Malformed launch pane key')
