import {
  Bug,
  CheckCircle2,
  Circle,
  CircleDashed,
  CircleDot,
  FlaskConical,
  Inbox,
  Lightbulb,
  ListTodo,
  Minus,
  SignalHigh,
  SignalLow,
  SignalMedium,
  TriangleAlert,
  XCircle
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { formatShortTimeAgo } from '@/lib/short-time-ago'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/tui-agent-display-names'
import type {
  IssueActor,
  IssueCancelReason,
  IssueKind,
  IssueLabelColor,
  IssuePriority,
  IssueStatus
} from '../../../../shared/issues/issue-types'

/** Display order of status groups and board columns. */
export const ISSUE_STATUS_ORDER: readonly IssueStatus[] = [
  'triage',
  'backlog',
  'todo',
  'in_progress',
  'done',
  'canceled'
]

/** Status order for the grouped list: what is moving comes first. */
export const ISSUE_LIST_GROUP_ORDER: readonly IssueStatus[] = [
  'triage',
  'in_progress',
  'todo',
  'backlog',
  'done',
  'canceled'
]

export function issueStatusLabel(status: IssueStatus): string {
  switch (status) {
    case 'triage':
      return translate('issues.status.triage', 'Triage')
    case 'backlog':
      return translate('issues.status.backlog', 'Backlog')
    case 'todo':
      return translate('issues.status.todo', 'Todo')
    case 'in_progress':
      return translate('issues.status.inProgress', 'In Progress')
    case 'done':
      return translate('issues.status.done', 'Done')
    case 'canceled':
      return translate('issues.status.canceled', 'Canceled')
  }
}

export function issueKindLabel(kind: IssueKind): string {
  switch (kind) {
    case 'bug':
      return translate('issues.kind.bug', 'Bug')
    case 'task':
      return translate('issues.kind.task', 'Task')
    case 'test_gap':
      return translate('issues.kind.testGap', 'Test gap')
    case 'idea':
      return translate('issues.kind.idea', 'Idea')
  }
}

export function issuePriorityLabel(priority: IssuePriority): string {
  switch (priority) {
    case 'urgent':
      return translate('issues.priority.urgent', 'Urgent')
    case 'high':
      return translate('issues.priority.high', 'High')
    case 'medium':
      return translate('issues.priority.medium', 'Medium')
    case 'low':
      return translate('issues.priority.low', 'Low')
    case 'none':
      return translate('issues.priority.none', 'No priority')
  }
}

export function issueCancelReasonLabel(reason: IssueCancelReason): string {
  switch (reason) {
    case 'wont_do':
      return translate('issues.cancelReason.wontDo', "Won't do")
    case 'duplicate':
      return translate('issues.cancelReason.duplicate', 'Duplicate')
    case 'already_fixed':
      return translate('issues.cancelReason.alreadyFixed', 'Already fixed')
    case 'cannot_reproduce':
      return translate('issues.cancelReason.cannotReproduce', 'Cannot reproduce')
  }
}

const STATUS_ICONS = {
  triage: Inbox,
  backlog: CircleDashed,
  todo: Circle,
  in_progress: CircleDot,
  done: CheckCircle2,
  canceled: XCircle
} as const

const STATUS_ICON_CLASS: Record<IssueStatus, string> = {
  triage: 'text-agent-question-text',
  backlog: 'text-muted-foreground',
  todo: 'text-foreground',
  in_progress: 'text-agent-working',
  done: 'text-agent-done-text',
  canceled: 'text-muted-foreground'
}

export function IssueStatusIcon({
  status,
  className
}: {
  status: IssueStatus
  className?: string
}): React.JSX.Element {
  const Icon = STATUS_ICONS[status]
  return <Icon className={cn('size-3.5 shrink-0', STATUS_ICON_CLASS[status], className)} />
}

const KIND_ICONS = { bug: Bug, task: ListTodo, test_gap: FlaskConical, idea: Lightbulb } as const

export function IssueKindIcon({
  kind,
  className
}: {
  kind: IssueKind
  className?: string
}): React.JSX.Element {
  const Icon = KIND_ICONS[kind]
  return (
    <span title={issueKindLabel(kind)} className="inline-flex shrink-0">
      <Icon className={cn('size-3.5 text-muted-foreground', className)} />
    </span>
  )
}

const PRIORITY_ICONS = {
  urgent: TriangleAlert,
  high: SignalHigh,
  medium: SignalMedium,
  low: SignalLow,
  none: Minus
} as const

export function IssuePriorityIcon({
  priority,
  className
}: {
  priority: IssuePriority
  className?: string
}): React.JSX.Element {
  const Icon = PRIORITY_ICONS[priority]
  return (
    <span title={issuePriorityLabel(priority)} className="inline-flex shrink-0">
      <Icon
        className={cn(
          'size-3.5',
          priority === 'urgent' ? 'text-agent-failed' : 'text-muted-foreground',
          className
        )}
      />
    </span>
  )
}

/** Label colors are dots only, drawn from the status and categorical lane tokens; the palette has no tokens of its own. */
const LABEL_COLOR_CLASS: Record<IssueLabelColor, string> = {
  gray: 'text-muted-foreground',
  red: 'text-agent-failed',
  orange: 'text-git-graph-lane-3',
  yellow: 'text-git-graph-lane-1',
  green: 'text-agent-done-text',
  teal: 'text-git-graph-lane-4',
  blue: 'text-agent-working',
  purple: 'text-git-graph-lane-5'
}

export function IssueLabelChip({
  name,
  color
}: {
  name: string
  color: IssueLabelColor
}): React.JSX.Element {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-1.5 text-2xs text-muted-foreground">
      <span className={cn('size-1.5 rounded-full bg-current', LABEL_COLOR_CLASS[color])} />
      {name}
    </span>
  )
}

const AGENT_NAMES = new Map<string, string>(Object.entries(TUI_AGENT_DISPLAY_NAMES))

/** Short filer or worker name for rows and activity: "you", "Claude", or a generic agent. */
export function issueActorLabel(actor: IssueActor): string {
  if (actor.kind === 'human') {
    return translate('issues.actor.you', 'you')
  }
  if (actor.kind === 'agent') {
    return AGENT_NAMES.get(actor.tool) ?? actor.tool
  }
  return translate('issues.actor.agent', 'Agent')
}

export function formatIssueAge(timestamp: number): string {
  return formatShortTimeAgo(timestamp)
}
