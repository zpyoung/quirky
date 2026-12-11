import { recognizeAgentProcess } from '../../shared/agent-process-recognition'
import type { AgentProcessIdentity } from '../../shared/agent-process-presence'
import { isRemoteForegroundEvidence } from '../../shared/foreground-process-evidence'
import type { AgentHookEventPayload } from '../../shared/agent-hook-listener/listener-event'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { inspectPtyProviderProcess } from '../providers/pty-process-inspection'
import type { IPtyProvider } from '../providers/pty-provider-contract'

const BUDGET_MS = 500

export type ConfirmClaudeHookProcess = (event: AgentHookEventPayload) => Promise<boolean>

export function createLocalClaudeHookProcessConfirmer(options: {
  getPtyId: (paneKey: string) => string | undefined
  getProvider: () => IPtyProvider | null
}): ConfirmClaudeHookProcess {
  const pending = new Map<string, Promise<boolean>>()
  return (event) => {
    const sender = event.agentPresence?.process
    if (
      !sender ||
      sender.platform !== process.platform ||
      event.connectionId !== null ||
      !event.worktreeId
    ) {
      return Promise.resolve(false)
    }
    const id = options.getPtyId(event.paneKey)
    const provider = options.getProvider()
    if (!id || !provider) {
      return Promise.resolve(false)
    }
    const key = JSON.stringify([id, event.paneKey, event.worktreeId, sender.pid, sender.startTime])
    const existing = pending.get(key)
    if (existing) {
      return withTimeout(existing, BUDGET_MS, false)
    }
    const proof = checkProcess(provider, id, event.paneKey, event.worktreeId, sender)
      .then(
        (matches) =>
          matches && options.getProvider() === provider && options.getPtyId(event.paneKey) === id
      )
      .catch(() => false)
      .finally(() => {
        pending.delete(key)
      })
    pending.set(key, proof)
    return withTimeout(proof, BUDGET_MS, false)
  }
}

async function checkProcess(
  provider: IPtyProvider,
  id: string,
  paneKey: string,
  worktreeId: string,
  sender: AgentProcessIdentity
): Promise<boolean> {
  const deadline = Date.now() + BUDGET_MS
  const rows = await provider.listProcesses({ deadlineMs: deadline })
  const row = rows.find(
    (candidate) =>
      candidate.id === id && candidate.paneKey === paneKey && candidate.worktreeId === worktreeId
  )
  if (!row?.incarnationId || row.wslDistro || row.exiting || Date.now() >= deadline) {
    return false
  }
  const result = await inspectPtyProviderProcess(provider, id, {
    expectedIncarnationId: row.incarnationId
  })
  const evidence = result.foregroundProcessEvidence
  return (
    Date.now() < deadline &&
    isRemoteForegroundEvidence(evidence) &&
    evidence.verdict === 'live' &&
    evidence.capturedAgeMs <= BUDGET_MS &&
    evidence.ptyId === id &&
    evidence.ptyIncarnationId === row.incarnationId &&
    evidence.fence.platform === 'posix' &&
    evidence.fence.shellPid === row.rootProcessId &&
    evidence.fence.process?.pid === sender.pid &&
    evidence.fence.process.startTime === sender.startTime &&
    recognizeAgentProcess(evidence.processName)?.agent === 'claude'
  )
}
