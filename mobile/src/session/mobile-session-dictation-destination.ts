import type { ExecutionHostId } from '../../../src/shared/execution-host'
import { isTerminalLeafId, makePaneKey } from '../../../src/shared/stable-pane-id'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../src/shared/structured-agent-session-projection'
import {
  insertMobileDictationAway,
  type MobileDictationAwayTarget
} from '../dictation/mobile-dictation-away-insert'
import type { MobileDictationAnchor } from '../dictation/mobile-dictation-text-insertion'
import { workspaceRouteHref } from '../navigation/workspace-execution-host'
import type { MobileSessionTab } from './mobile-session-route-types'
import type { RpcClient } from '../transport/rpc-client'

export type MobileDictationCapturedTarget =
  | {
      readonly field: 'chat'
      readonly scope: string | null
      readonly anchor: MobileDictationAnchor | null
    }
  | { readonly field: 'live'; readonly handle: string }
  | { readonly field: 'buffered'; readonly handle: string | null }

function sessionTabPaneKey(tab: MobileSessionTab | null): string | undefined {
  if (tab?.type === 'terminal' && tab.leafId && isTerminalLeafId(tab.leafId)) {
    return makePaneKey(tab.parentTabId ?? tab.id, tab.leafId)
  }
  if (tab?.type === 'agent-session') {
    return structuredAgentSessionPaneKey(structuredAgentSessionTabId(tab.sessionId), tab.sessionId)
  }
  return undefined
}

export function mobileSessionDictationDestination(
  captured: MobileDictationCapturedTarget,
  {
    hostId,
    worktreeId,
    worktreeName,
    executionHost,
    activeSessionTab,
    client
  }: {
    hostId: string
    worktreeId: string
    worktreeName: string | undefined
    executionHost: ExecutionHostId | undefined
    activeSessionTab: MobileSessionTab | null
    client: RpcClient | null
  }
) {
  let target: MobileDictationAwayTarget = null
  if (captured.field === 'chat') {
    if (captured.scope !== null) {
      target = { field: 'chat', scope: captured.scope }
    }
  } else if (captured.handle) {
    target = { field: 'live', handle: captured.handle }
  }

  const paneKey = sessionTabPaneKey(activeSessionTab)
  const title = activeSessionTab?.title || worktreeName || 'Session'
  const query = new URLSearchParams()
  if (worktreeName) {
    query.set('name', worktreeName)
  }
  if (paneKey) {
    query.set('paneKey', paneKey)
  }
  const qs = query.toString()
  const href = workspaceRouteHref(
    `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}${qs ? `?${qs}` : ''}`,
    executionHost
  )
  return {
    insertAway: (text: string) => insertMobileDictationAway(target, client, text),
    typesIntoTerminal: target?.field === 'live',
    title,
    paneKey,
    href
  }
}
