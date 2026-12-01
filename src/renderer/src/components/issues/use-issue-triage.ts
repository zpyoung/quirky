import { useCallback, useEffect, useRef, useState } from 'react'
import type { IssueTriageResult } from '../../../../shared/issues/issue-types'
import { issuesClientTarget } from '@/store/slices/issues'
import { issuesTriage, issuesTriageSeen, type IssueTarget } from '@/runtime/runtime-issues-client'

type UseIssueTriageResult = {
  triage: IssueTriageResult | null
  error: string | null
  refresh: () => void
}

/**
 * The triage queue and agent changes for a target, refetched whenever the issues store revision
 * moves. Leaving the inbox marks agent changes as seen, so they stay listed for the whole visit.
 */
export function useIssueTriage(
  target: IssueTarget,
  environmentId: string | undefined,
  revision: number
): UseIssueTriageResult {
  const [triage, setTriage] = useState<IssueTriageResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const generation = useRef(0)
  const received = useRef(false)
  const { workspace, project, group } = target

  const refresh = useCallback(() => {
    const requestGeneration = ++generation.current
    const client = issuesClientTarget(environmentId)
    issuesTriage(client, { target: { workspace, project, group } })
      .then((result) => {
        if (requestGeneration === generation.current) {
          received.current = true
          setTriage(result)
          setError(null)
        }
      })
      .catch((cause: unknown) => {
        if (requestGeneration === generation.current) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      })
  }, [workspace, project, group, environmentId])

  useEffect(() => {
    refresh()
  }, [refresh, revision])

  useEffect(() => {
    received.current = false
    return () => {
      // a dev remount runs this cleanup before any result lands; marking seen then would hide the changes
      if (!received.current) {
        return
      }
      void issuesTriageSeen(issuesClientTarget(environmentId), {
        target: { workspace, project, group }
      }).catch(() => undefined)
    }
  }, [workspace, project, group, environmentId])

  return { triage, error, refresh }
}
