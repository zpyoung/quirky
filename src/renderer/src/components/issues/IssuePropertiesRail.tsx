import { ChevronDown, GitBranch, Play } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  type IssueLabel,
  type IssueRecord,
  type IssueRelation
} from '../../../../shared/issues/issue-types'
import type { IssueFieldPatch } from '@/store/slices/issues'
import {
  formatIssueAge,
  IssueKindIcon,
  IssuePriorityIcon,
  issueActorLabel,
  issueKindLabel,
  issuePriorityLabel
} from './issue-display'
import { IssueLabelsPicker } from './IssueLabelsPicker'
import { IssueStatusMenu } from './IssueStatusMenu'
import { IssueRunWorkflowButton } from './workflows/IssueRunWorkflowButton'
import { resolveIssueLocationWorktreeId } from './issue-location-worktree'
import { findOpenIssueSession, openIssueLocation } from './issue-workspace-navigation'

function relationLabel(relation: IssueRelation): string {
  if (relation.kind === 'duplicate_of') {
    return relation.direction === 'out'
      ? translate('issues.rail.duplicateOf', 'Duplicate of')
      : translate('issues.rail.duplicatedBy', 'Duplicated by')
  }
  if (relation.kind === 'blocks') {
    return relation.direction === 'out'
      ? translate('issues.rail.blocks', 'Blocks')
      : translate('issues.rail.blockedBy', 'Blocked by')
  }
  return translate('issues.rail.related', 'Related')
}

function RailRow({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-2 text-[13px]">
      <span className="pt-1 text-xs text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

type IssuePropertiesRailProps = {
  targetKey: string
  issue: IssueRecord
  labelCatalog: readonly IssueLabel[]
  readOnly: boolean
  onPatch: (patch: IssueFieldPatch) => void
  onSelectIssueId: (id: string) => void
  onStartWork: () => void
}

export function IssuePropertiesRail({
  targetKey,
  issue,
  labelCatalog,
  readOnly,
  onPatch,
  onSelectIssueId,
  onStartWork
}: IssuePropertiesRailProps): React.JSX.Element {
  const knownWorktreeName = useAppStore((state) => {
    const id = issue.filedBy.kind === 'human' ? undefined : issue.filedBy.worktreeId
    return id ? state.getKnownWorktreeById(id)?.displayName : undefined
  })
  const canOpenLocation = useAppStore(
    (state) => resolveIssueLocationWorktreeId(issue, state) !== null
  )
  const filedBy = issue.filedBy
  const session = filedBy.kind === 'agent' ? filedBy.session : null
  const focusSession = session
    ? findOpenIssueSession(session, filedBy.kind === 'agent' ? filedBy.worktreeId : undefined)
    : null

  return (
    <aside className="flex w-60 shrink-0 flex-col gap-3 border-l border-border p-3">
      <RailRow label={translate('issues.rail.status', 'Status')}>
        <IssueStatusMenu
          status={issue.status}
          disabled={readOnly}
          onChange={(status, cancelReason) =>
            onPatch({ status, ...(cancelReason ? { cancelReason } : {}) })
          }
        />
      </RailRow>
      <RailRow label={translate('issues.rail.priority', 'Priority')}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs" disabled={readOnly} className="justify-start">
              <IssuePriorityIcon priority={issue.priority} />
              {issuePriorityLabel(issue.priority)}
              <ChevronDown className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              value={issue.priority}
              onValueChange={(value) => {
                const priority = ISSUE_PRIORITIES.find((candidate) => candidate === value)
                if (priority) {
                  onPatch({ priority })
                }
              }}
            >
              {ISSUE_PRIORITIES.map((priority) => (
                <DropdownMenuRadioItem key={priority} value={priority}>
                  {issuePriorityLabel(priority)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </RailRow>
      <RailRow label={translate('issues.rail.kind', 'Kind')}>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs" disabled={readOnly} className="justify-start">
              <IssueKindIcon kind={issue.kind} />
              {issueKindLabel(issue.kind)}
              <ChevronDown className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup
              value={issue.kind}
              onValueChange={(value) => {
                const kind = ISSUE_KINDS.find((candidate) => candidate === value)
                if (kind) {
                  onPatch({ kind })
                }
              }}
            >
              {ISSUE_KINDS.map((kind) => (
                <DropdownMenuRadioItem key={kind} value={kind}>
                  {issueKindLabel(kind)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </RailRow>
      <RailRow label={translate('issues.rail.labels', 'Labels')}>
        <IssueLabelsPicker
          selected={issue.labels}
          catalog={labelCatalog}
          disabled={readOnly}
          onChange={(labels) => onPatch({ labels })}
        />
      </RailRow>
      {issue.location ? (
        <RailRow label={translate('issues.rail.location', 'Location')}>
          <button
            type="button"
            disabled={!canOpenLocation}
            title={
              canOpenLocation
                ? undefined
                : translate('issues.rail.noWorkspace', 'No workspace of this project is open here')
            }
            onClick={() => openIssueLocation(issue)}
            className="break-all text-left font-mono text-xs text-primary hover:underline disabled:cursor-not-allowed disabled:text-muted-foreground disabled:no-underline"
          >
            {issue.location.path}
            {issue.location.line ? `:${issue.location.line}` : ''}
          </button>
        </RailRow>
      ) : null}
      {issue.relations.length > 0 ? (
        <RailRow label={translate('issues.rail.relations', 'Relations')}>
          <ul className="flex flex-col gap-0.5">
            {issue.relations.map((relation) => (
              <li key={`${relation.kind}:${relation.direction}:${relation.otherId}`}>
                <span className="text-muted-foreground">{relationLabel(relation)} </span>
                <button
                  type="button"
                  onClick={() => onSelectIssueId(relation.otherId)}
                  className="font-mono text-xs text-primary hover:underline"
                >
                  {relation.otherId}
                </button>
              </li>
            ))}
          </ul>
        </RailRow>
      ) : null}
      {issue.linkedWork.length > 0 ? (
        <RailRow label={translate('issues.rail.work', 'Work')}>
          <ul className="flex flex-col gap-0.5">
            {issue.linkedWork.map((work) => {
              if (work.kind === 'worktree') {
                return (
                  <li key={`worktree:${work.worktreeId}`} className="flex items-center gap-1">
                    <GitBranch className="size-3 shrink-0 text-muted-foreground" />
                    <span className="truncate">{work.branch ?? work.name}</span>
                  </li>
                )
              }
              if (work.kind === 'pr') {
                return (
                  <li key={`pr:${work.number}`}>
                    <a
                      href={work.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-primary hover:underline"
                    >
                      {translate('issues.rail.pullRequest', 'PR #{{number}}', {
                        number: work.number
                      })}
                    </a>
                    <span className="text-muted-foreground"> · {work.state}</span>
                  </li>
                )
              }
              return (
                <li
                  key={`session:${work.session.paneKey ?? work.session.agentSessionId ?? work.label}`}
                >
                  {work.label}
                </li>
              )
            })}
          </ul>
        </RailRow>
      ) : null}
      <RailRow label={translate('issues.rail.filedBy', 'Filed by')}>
        <div className="flex flex-col gap-1">
          <span>
            {issueActorLabel(filedBy)}
            {filedBy.kind === 'agent' && filedBy.model ? ` (${filedBy.model})` : ''}
            {knownWorktreeName
              ? ` ${translate('issues.rail.inWorktree', 'in {{name}}', { name: knownWorktreeName })}`
              : ''}
          </span>
          <span className="text-xs text-muted-foreground">{formatIssueAge(issue.createdAt)}</span>
          {session ? (
            <Button
              variant="link"
              size="xs"
              disabled={!focusSession}
              title={
                focusSession ? undefined : translate('issues.rail.sessionEnded', 'Session ended')
              }
              className="justify-start"
              onClick={() => focusSession?.()}
            >
              {focusSession
                ? translate('issues.rail.openSession', 'Open session')
                : translate('issues.rail.sessionEnded', 'Session ended')}
            </Button>
          ) : null}
        </div>
      </RailRow>
      <Button variant="outline" size="sm" disabled={readOnly} onClick={onStartWork}>
        <Play />
        {translate('issues.rail.startWork', 'Start work…')}
      </Button>
      <IssueRunWorkflowButton targetKey={targetKey} issue={issue} readOnly={readOnly} />
    </aside>
  )
}
