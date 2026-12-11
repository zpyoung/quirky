import { recognizeAgentProcess } from '../../shared/agent-process-recognition'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { AgentProcessIdentity } from '../../shared/agent-process-presence'
import { isRemoteForegroundEvidence } from '../../shared/foreground-process-evidence'
import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { getPtyIdForPaneKey } from '../ipc/pty/pane/key-state'
import { ptyIncarnationById, ptyOwnership } from '../ipc/pty/provider/ownership-state'
import type {
  PtyProcessInspection,
  PtyProcessInspectionOptions
} from '../providers/pty-process-inspection'
import type { IPtyProvider } from '../providers/pty-provider-contract'

const BUDGET_MS = 500

type ClaudeHookProcessProvider = Pick<IPtyProvider, 'listProcesses'> & {
  inspectProcess?: (
    id: string,
    options: PtyProcessInspectionOptions
  ) => Promise<PtyProcessInspection>
}

export type LocalClaudeHookProcessProof = { isCurrent: () => boolean }
type ProcessProof = LocalClaudeHookProcessProof | 'different-owner' | 'unverifiable'
export type ConfirmClaudeHookProcess = (event: AgentHookEventPayload) => Promise<ProcessProof>

export function createLocalClaudeHookProcessConfirmer(
  getProvider: () => ClaudeHookProcessProvider | null
): ConfirmClaudeHookProcess {
  const pending = new Map<string, Promise<ProcessProof>>()
  return (event) => {
    const sender = event.agentPresence?.process
    if (
      !sender ||
      sender.platform !== process.platform ||
      event.connectionId !== null ||
      !event.worktreeId
    ) {
      return Promise.resolve('unverifiable')
    }
    const { paneKey, worktreeId } = event
    const id = getPtyIdForPaneKey(paneKey)
    const host = id ? ptyOwnership.get(id) : undefined
    if (host && host !== LOCAL_EXECUTION_HOST_ID) {
      return Promise.resolve('different-owner')
    }
    const incarnation = id ? ptyIncarnationById.get(id) : undefined
    const provider = getProvider()
    if (!id || !incarnation || !provider?.inspectProcess || host !== LOCAL_EXECUTION_HOST_ID) {
      return Promise.resolve('unverifiable')
    }
    const isCurrent = () =>
      getProvider() === provider &&
      getPtyIdForPaneKey(paneKey) === id &&
      ptyOwnership.get(id) === LOCAL_EXECUTION_HOST_ID &&
      ptyIncarnationById.get(id) === incarnation
    const key = JSON.stringify([id, incarnation, paneKey, worktreeId, sender.pid, sender.startTime])
    const existing = pending.get(key)
    if (existing) {
      return withTimeout(existing, BUDGET_MS, 'unverifiable')
    }
    const proof = checkProcess(provider, id, incarnation, paneKey, worktreeId, sender)
      .then((result): ProcessProof =>
        !isCurrent() ? 'different-owner' : result === 'confirmed' ? { isCurrent } : result
      )
      .catch(() => 'unverifiable' as const)
      .finally(() => {
        pending.delete(key)
      })
    pending.set(key, proof)
    return withTimeout(proof, BUDGET_MS, 'unverifiable')
  }
}

async function checkProcess(
  provider: ClaudeHookProcessProvider,
  id: string,
  incarnation: string,
  paneKey: string,
  worktreeId: string,
  sender: AgentProcessIdentity
): Promise<'confirmed' | 'unverifiable' | 'different-owner'> {
  const deadline = Date.now() + BUDGET_MS
  const rows = await provider.listProcesses({ deadlineMs: deadline })
  const row = rows.find((candidate) => candidate.id === id)
  if (
    !row?.paneKey ||
    !row.worktreeId ||
    !row.incarnationId ||
    row.exiting ||
    Date.now() >= deadline
  ) {
    return 'unverifiable'
  }
  if (
    row.paneKey !== paneKey ||
    row.worktreeId !== worktreeId ||
    row.incarnationId !== incarnation ||
    row.wslDistro
  ) {
    return 'different-owner'
  }
  const result = await provider.inspectProcess?.(id, { expectedIncarnationId: incarnation })
  const evidence = result?.foregroundProcessEvidence
  if (
    Date.now() >= deadline ||
    !isRemoteForegroundEvidence(evidence) ||
    evidence.verdict !== 'live' ||
    evidence.capturedAgeMs > BUDGET_MS ||
    evidence.fence.platform !== 'posix' ||
    !row.rootProcessId ||
    !evidence.fence.process
  ) {
    return 'unverifiable'
  }
  return evidence.ptyId === id &&
    evidence.ptyIncarnationId === incarnation &&
    evidence.fence.shellPid === row.rootProcessId &&
    evidence.fence.process.pid === sender.pid &&
    evidence.fence.process.startTime === sender.startTime &&
    recognizeAgentProcess(evidence.processName)?.agent === 'claude'
    ? 'confirmed'
    : 'different-owner'
}
