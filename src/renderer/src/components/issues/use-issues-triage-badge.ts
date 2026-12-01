import { useAppStore } from '@/store'
import { issuesTriageCount } from '@/store/slices/issues'

/** Triage plus stale count for the project the user is looking at; zero until a badge target is set. */
export function useIssuesTriageBadge(): number {
  return useAppStore((state) =>
    issuesTriageCount(state.issuesTargets?.[state.issuesBadgeTargetKey ?? ''])
  )
}
