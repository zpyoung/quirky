import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { useIssuesDefaultTarget } from './use-issues-default-target'

/**
 * Keeps the triage summary of the visible project loaded and live so the nav and right-sidebar
 * badges can read it. Mounted once in the app shell; renders nothing.
 */
export function IssuesTriageBadgeRetainer(): null {
  const activeView = useAppStore((state) => state.activeView)
  const pageData = useAppStore((state) => state.issuesPageData)
  const retainIssuesTarget = useAppStore((state) => state.retainIssuesTarget)
  const setIssuesBadgeTargetKey = useAppStore((state) => state.setIssuesBadgeTargetKey)
  const fallback = useIssuesDefaultTarget()
  const onPage = activeView === 'issues' || activeView === 'ledger'
  const spec = onPage && pageData.target ? pageData : fallback
  const workspace = spec?.target?.workspace
  const project = spec?.target?.project
  const group = spec?.target?.group
  const environmentId = spec?.environmentId

  useEffect(() => {
    if (!workspace && !project && !group) {
      setIssuesBadgeTargetKey(null)
      return
    }
    const retained = retainIssuesTarget({ workspace, project, group }, environmentId, 'summary')
    setIssuesBadgeTargetKey(retained.key)
    return retained.release
  }, [workspace, project, group, environmentId, retainIssuesTarget, setIssuesBadgeTargetKey])

  return null
}
