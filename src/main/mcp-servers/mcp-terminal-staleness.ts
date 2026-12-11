import type { StaleMcpTerminal } from '../../shared/mcp-servers/mcp-servers'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { readMcpHostListFile } from './mcp-host-list-file'
import { currentMcpTerminalFingerprint } from './mcp-launch-servers'
import { readMcpTerminalDelivery } from './mcp-terminal-delivery-record'

const MAX_TRACKED_TERMINALS = 400

export async function listStaleMcpTerminals(
  runtime: Pick<QuirkyRuntimeService, 'listTerminals' | 'getTerminalAgentStatus'>,
  candidate?: { handle: string; incarnationId: string }
): Promise<StaleMcpTerminal[]> {
  const { terminals } = await runtime.listTerminals(undefined, MAX_TRACKED_TERMINALS, {
    requireFreshPtyLiveness: true,
    includeVisualLayouts: false,
    ...(candidate ? { handles: [candidate.handle] } : {})
  })
  const snapshot = await readMcpHostListFile()
  const fingerprints = new Map<string, string | null>()
  const stale: StaleMcpTerminal[] = []
  for (const row of terminals) {
    if (
      !row.connected ||
      (row.verdict !== undefined && row.verdict !== 'live') ||
      row.orphaned ||
      !row.ptyId ||
      !row.incarnationId ||
      (candidate &&
        (candidate.handle !== row.handle || candidate.incarnationId !== row.incarnationId))
    ) {
      continue
    }
    const receipt = await readMcpTerminalDelivery(row.ptyId, row.incarnationId)
    if (
      !receipt ||
      receipt.workspaceId !== row.worktreeId ||
      (row.agentIdentity && row.agentIdentity !== receipt.agent)
    ) {
      continue
    }
    const key = JSON.stringify([receipt.agent, receipt.workspaceId, receipt.configPath])
    let fingerprint = fingerprints.get(key)
    if (fingerprint === undefined) {
      fingerprint = await currentMcpTerminalFingerprint(receipt, snapshot).catch(() => null)
      fingerprints.set(key, fingerprint)
    }
    if (!fingerprint || fingerprint === receipt.fingerprint) {
      continue
    }
    const status =
      row.agentIdentity === receipt.agent
        ? await runtime.getTerminalAgentStatus(row.handle).catch(() => null)
        : null
    stale.push({
      handle: row.handle,
      ptyId: row.ptyId,
      incarnationId: row.incarnationId,
      worktreeId: row.worktreeId,
      tabId: row.tabId,
      leafId: row.leafId,
      title: row.paneTitle ?? row.title ?? receipt.agent,
      agent: receipt.agent,
      idle: status?.status === 'idle' && status.isRunningAgent
    })
  }
  return stale
}
