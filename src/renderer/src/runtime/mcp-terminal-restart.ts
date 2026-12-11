import type { StaleMcpTerminal } from '../../../shared/mcp-servers/mcp-servers'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import {
  parseRemoteRuntimePtyId,
  isRemoteRuntimePtyId
} from '../../../shared/remote-runtime-pty-id'
import { makePaneKey } from '../../../shared/stable-pane-id'
import { getEligiblePane, toRuntimePtyId } from '@/lib/agent-hibernation-pane-eligibility'
import { getAllDrivers } from '@/lib/pane-manager/mobile-driver-state'
import { mergePendingTerminalInputActivity } from '@/lib/terminal-input-activity-coalescing'
import { requestBackgroundTerminalWorktreeMount } from '@/components/terminal/background-terminal-worktree-mount'
import {
  WAKE_HIBERNATED_AGENTS_WORKTREE_EVENT,
  type WakeHibernatedAgentsWorktreeDetail
} from '@/constants/terminal'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from './runtime-rpc-client'

export async function restartStaleMcpTerminal(
  host: RuntimeClientTarget,
  selected: StaleMcpTerminal
): Promise<'requested' | 'parked' | 'changed'> {
  const terminal = await callRuntimeRpc<StaleMcpTerminal | null>(
    host,
    'mcpServers.sessions.confirmRestart',
    {
      handle: selected.handle,
      incarnationId: selected.incarnationId
    }
  )
  if (
    !terminal ||
    terminal.ptyId !== selected.ptyId ||
    terminal.worktreeId !== selected.worktreeId ||
    terminal.tabId !== selected.tabId ||
    terminal.leafId !== selected.leafId
  ) {
    return 'changed'
  }
  const { worktreeId, tabId, leafId, ptyId, handle } = terminal
  const state = useAppStore.getState()
  const tab = state.tabsByWorktree[worktreeId]?.find(({ id }) => id === tabId)
  const layout = state.terminalLayoutsByTabId[tabId]
  const rendererPty = layout?.ptyIdsByLeafId?.[leafId]
  if (!tab || !layout || !rendererPty) {
    return 'changed'
  }
  const remote = parseRemoteRuntimePtyId(rendererPty)
  if (
    host.kind === 'environment'
      ? remote?.environmentId !== host.environmentId ||
        (remote.handle !== handle && remote.handle !== ptyId)
      : isRemoteRuntimePtyId(rendererPty) || rendererPty !== ptyId
  ) {
    return 'changed'
  }
  const paneKey = makePaneKey(tabId, leafId)
  const entry = state.agentStatusByPaneKey[paneKey]
  if (!entry || entry.agentType !== terminal.agent) {
    return 'changed'
  }
  // The user's request replaces the idle delay, not the resume, typing, or ownership checks.
  const eligible = getEligiblePane({
    entry,
    tab,
    layout,
    livePtyIds: new Set([toRuntimePtyId(rendererPty)]),
    sleepingAgentSessionsByPaneKey: state.sleepingAgentSessionsByPaneKey,
    lastTerminalInputAtByPaneKey: mergePendingTerminalInputActivity(
      state.lastTerminalInputAtByPaneKey
    ),
    foregroundTerminalLastSeenAtByTabId: {},
    ptyBindingFirstSeenAtByPaneKey: {},
    boundaryResolvedAtByPaneKey: {},
    mobileLockedPtyIds: new Set(
      [...getAllDrivers()]
        .filter(([, driver]) => driver.kind === 'mobile')
        .map(([id]) => toRuntimePtyId(id))
    ),
    now: Date.now(),
    idleMs: 0
  })
  if (!eligible) {
    return 'changed'
  }
  await state.shutdownCompletedAgentPaneForHibernation(worktreeId, {
    tabId,
    leafId,
    paneKey,
    ptyId: rendererPty,
    ...(remote ? { expectedRuntimePtyId: ptyId } : {})
  })
  const wokenClaimKeys = new Set<string>()
  window.dispatchEvent(
    new CustomEvent<WakeHibernatedAgentsWorktreeDetail>(WAKE_HIBERNATED_AGENTS_WORKTREE_EVENT, {
      detail: { worktreeId, targetPaneKey: paneKey, wokenClaimKeys }
    })
  )
  if (wokenClaimKeys.size > 0) {
    return 'requested'
  }
  if (layout.root?.type === 'leaf' && layout.root.leafId === leafId) {
    requestBackgroundTerminalWorktreeMount({ worktreeId, tabIds: [tabId] })
    return 'requested'
  }
  return 'parked'
}
