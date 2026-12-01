import { useEffect, useMemo, useState } from 'react'
import { Maximize2, Plus } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { issuesTargetKey } from '@/store/slices/issues'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  isIssueClosed,
  issuePriorityRank,
  type IssueRecord
} from '../../../../shared/issues/issue-types'
import { IssueRow } from '../issues/IssueRow'
import { IssuesLoadingRows } from '../issues/IssuesPageStates'
import { issueTouchesWorktree } from '../issues/issue-view-filters'
import { useIssuesDefaultTarget } from '../issues/use-issues-default-target'

type PanelScope = 'worktree' | 'project'

function byPriorityThenNewest(a: IssueRecord, b: IssueRecord): number {
  return issuePriorityRank(a.priority) - issuePriorityRank(b.priority) || b.number - a.number
}

function SectionLabel({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <h3 className="px-3 pt-2 pb-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
      {children}
    </h3>
  )
}

/** Compact issue list for the active worktree's project, beside the work itself. */
export default function IssuesPanel({
  isVisible = true
}: {
  isVisible?: boolean
}): React.JSX.Element {
  const spec = useIssuesDefaultTarget()
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  const retainIssuesTarget = useAppStore((state) => state.retainIssuesTarget)
  const selectIssue = useAppStore((state) => state.selectIssue)
  const openIssuesPage = useAppStore((state) => state.openIssuesPage)
  const requestIssueQuickCreate = useAppStore((state) => state.requestIssueQuickCreate)
  const [scope, setScope] = useState<PanelScope>('worktree')
  const { workspace, project, group } = spec?.target ?? {}
  const environmentId = spec?.environmentId
  const hasTarget = Boolean(workspace || project || group)
  const key = hasTarget ? issuesTargetKey(environmentId, { workspace, project, group }) : null
  const state = useAppStore((store) => (key ? store.issuesTargets[key] : undefined))

  useEffect(() => {
    if (!isVisible || !hasTarget) {
      return
    }
    return retainIssuesTarget({ workspace, project, group }, environmentId, 'full').release
  }, [isVisible, hasTarget, workspace, project, group, environmentId, retainIssuesTarget])

  const { triage, rest } = useMemo(() => {
    const open = (state?.issues ?? []).filter((issue) => !isIssueClosed(issue.status))
    const triageIssues = open
      .filter((issue) => issue.status === 'triage')
      .sort(byPriorityThenNewest)
    const others = open
      .filter(
        (issue) =>
          issue.status !== 'triage' &&
          (scope === 'project' ||
            (activeWorktreeId !== null && issueTouchesWorktree(issue, activeWorktreeId)))
      )
      .sort(byPriorityThenNewest)
    return { triage: triageIssues, rest: others }
  }, [state?.issues, scope, activeWorktreeId])

  const openInPage = (issueId: string | null): void => {
    if (!spec || !key) {
      return
    }
    if (issueId) {
      selectIssue(key, issueId)
    }
    openIssuesPage(spec)
  }

  const handleSelect = (issue: IssueRecord): void => openInPage(issue.id)
  const empty = triage.length === 0 && rest.length === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1 border-b border-border px-3 py-2">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={scope}
          aria-label={translate('issues.panel.scope', 'Issue scope')}
          onValueChange={(value) => {
            if (value === 'worktree' || value === 'project') {
              setScope(value)
            }
          }}
        >
          <ToggleGroupItem value="worktree">
            {translate('issues.panel.thisWorktree', 'This worktree')}
          </ToggleGroupItem>
          <ToggleGroupItem value="project">
            {translate('issues.panel.project', 'Project')}
          </ToggleGroupItem>
        </ToggleGroup>
        <Button
          variant="ghost"
          size="icon-xs"
          className="ml-auto"
          disabled={!key || state?.readOnly === true}
          aria-label={translate('issues.panel.newIssue', 'New issue')}
          onClick={() => requestIssueQuickCreate(key ?? undefined)}
        >
          <Plus />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          disabled={!key}
          aria-label={translate('issues.panel.openPage', 'Open in the Issues page')}
          onClick={() => openInPage(null)}
        >
          <Maximize2 />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek pb-2">
        {!key ? (
          <p className="p-4 text-sm text-muted-foreground">
            {translate('issues.panel.noWorkspace', 'Open a workspace to see its issues.')}
          </p>
        ) : !state?.loaded ? (
          state?.error ? (
            <p className="p-4 text-sm text-muted-foreground">{state.error}</p>
          ) : (
            <IssuesLoadingRows />
          )
        ) : empty ? (
          <div className="flex flex-col items-start gap-2 p-4">
            <p className="text-sm text-muted-foreground">
              {scope === 'worktree'
                ? translate(
                    'issues.panel.emptyWorktree',
                    'Nothing filed or worked on in this worktree.'
                  )
                : translate('issues.panel.emptyProject', 'No open issues in this project.')}
            </p>
            {scope === 'worktree' ? (
              <Button variant="outline" size="sm" onClick={() => setScope('project')}>
                {translate('issues.panel.showProject', 'Show the whole project')}
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            {triage.length > 0 ? (
              <>
                <SectionLabel>
                  {translate('issues.panel.triage', 'Triage · {{count}}', { count: triage.length })}
                </SectionLabel>
                {triage.map((issue) => (
                  <IssueRow key={issue.uid} issue={issue} compact onSelect={handleSelect} />
                ))}
              </>
            ) : null}
            {rest.length > 0 ? (
              <>
                <SectionLabel>
                  {scope === 'worktree'
                    ? translate('issues.panel.hereCount', 'Filed or worked here · {{count}}', {
                        count: rest.length
                      })
                    : translate('issues.panel.openCount', 'Open · {{count}}', {
                        count: rest.length
                      })}
                </SectionLabel>
                {rest.map((issue) => (
                  <IssueRow key={issue.uid} issue={issue} compact onSelect={handleSelect} />
                ))}
              </>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
