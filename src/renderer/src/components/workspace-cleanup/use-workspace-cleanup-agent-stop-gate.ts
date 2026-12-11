import { useCallback, useState } from 'react'
import { useAppStore } from '@/store'
import type { WorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../shared/workspace-cleanup-host-identity'
import { getWorkspaceCleanupAgentEvidence } from '@/store/slices/workspace-cleanup-agent-evidence'
import { withWorkspaceCleanupAgentStopApproval } from './workspace-cleanup-agent-stop-approval'

export type WorkspaceCleanupAgentStopRequest = {
  /** Workspaces with a live agent at the last delete click, in confirmation order. */
  candidates: WorkspaceCleanupCandidate[]
}

export type WorkspaceCleanupAgentStopGate = {
  request: WorkspaceCleanupAgentStopRequest | null
  /**
   * Reads live agents now; returns the candidates stamped with the user's agent-stop approval,
   * or null after opening (or refreshing) the stop step for agents the user has not approved.
   */
  approve: (candidates: readonly WorkspaceCleanupCandidate[]) => WorkspaceCleanupCandidate[] | null
  clear: () => void
}

export function useWorkspaceCleanupAgentStopGate(): WorkspaceCleanupAgentStopGate {
  const [request, setRequest] = useState<WorkspaceCleanupAgentStopRequest | null>(null)

  const approve = useCallback<WorkspaceCleanupAgentStopGate['approve']>(
    (candidates) => {
      // Why: the scan snapshot can be minutes old; an agent may have started since.
      const agentEvidence = getWorkspaceCleanupAgentEvidence(useAppStore.getState(), candidates)
      const approvedIdentities = new Set(
        request?.candidates.map(getWorkspaceCleanupCandidateIdentity)
      )
      const liveCandidates = candidates.filter(
        (candidate) => agentEvidence.get(getWorkspaceCleanupCandidateIdentity(candidate)) === 'live'
      )
      if (
        liveCandidates.some(
          (candidate) => !approvedIdentities.has(getWorkspaceCleanupCandidateIdentity(candidate))
        )
      ) {
        setRequest({ candidates: liveCandidates })
        return null
      }
      setRequest(null)
      return candidates.map((candidate) =>
        withWorkspaceCleanupAgentStopApproval(
          candidate,
          approvedIdentities.has(getWorkspaceCleanupCandidateIdentity(candidate))
        )
      )
    },
    [request]
  )

  const clear = useCallback(() => setRequest(null), [])

  return { request, approve, clear }
}
