import {
  Archive,
  ArchiveRestore,
  Check,
  CircleHelp,
  File,
  GitBranch,
  GitPullRequest,
  Link,
  RotateCw,
  Scale,
  ToggleRight,
  Undo2,
  Unlink,
  Workflow,
  type LucideIcon
} from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type {
  ActivityEntry,
  ActivityKind
} from '../../../../shared/fork-workstreams/workstream-types'

const GLYPH_BY_KIND: Record<ActivityKind, LucideIcon> = {
  'worktree-created': GitBranch,
  'worktree-removed': GitBranch,
  'worker-started': Workflow,
  'worker-done': Workflow,
  'todo-changed': File,
  milestone: File,
  'escalation-settled': Check,
  'orchestrator-restarted': RotateCw,
  'pr-opened': GitPullRequest,
  'member-attached': Link,
  'member-detached': Unlink,
  escalated: CircleHelp,
  closed: Archive,
  reopened: ArchiveRestore,
  'decision-requested': CircleHelp,
  'decision-settled': Check,
  'decision-reopened': Undo2,
  'rule-changed': Scale,
  'liaison-restarted': RotateCw,
  'liaison-toggled': ToggleRight
}

const KNOWN_ACTIVITY_KINDS: ReadonlySet<string> = new Set(Object.keys(GLYPH_BY_KIND))

function verbOf(kind: ActivityKind): string {
  switch (kind) {
    case 'worktree-created':
      return translate(
        'components.fork-workstreams.chat.activityWorktreeCreated',
        'Created worktree'
      )
    case 'worktree-removed':
      return translate(
        'components.fork-workstreams.chat.activityWorktreeRemoved',
        'Removed worktree'
      )
    case 'worker-started':
      return translate('components.fork-workstreams.chat.activityWorkerStarted', 'Started worker')
    case 'worker-done':
      return translate('components.fork-workstreams.chat.activityWorkerDone', 'Worker finished')
    case 'todo-changed':
      return translate('components.fork-workstreams.chat.activityTodoChanged', 'Updated todos')
    case 'pr-opened':
      return translate('components.fork-workstreams.chat.activityPrOpened', 'Opened pull request')
    case 'member-attached':
      return translate(
        'components.fork-workstreams.chat.activityMemberAttached',
        'Attached workspace'
      )
    case 'member-detached':
      return translate(
        'components.fork-workstreams.chat.activityMemberDetached',
        'Detached workspace'
      )
    case 'orchestrator-restarted':
      return translate(
        'components.fork-workstreams.chat.activityOrchestratorRestarted',
        'Orchestrator restarted'
      )
    case 'escalated':
      return translate('components.fork-workstreams.chat.activityEscalated', 'Escalated to you')
    case 'escalation-settled':
      return translate(
        'components.fork-workstreams.chat.activityEscalationSettled',
        'Escalation answered'
      )
    case 'milestone':
      return translate('components.fork-workstreams.chat.activityMilestone', 'Milestone')
    case 'closed':
      return translate('components.fork-workstreams.chat.activityClosed', 'Closed workstream')
    case 'reopened':
      return translate('components.fork-workstreams.chat.activityReopened', 'Reopened workstream')
    case 'decision-requested':
      return translate(
        'components.fork-workstreams.chat.activityDecisionRequested',
        'Asked for a decision'
      )
    case 'decision-settled':
      return translate(
        'components.fork-workstreams.chat.activityDecisionSettled',
        'Settled a decision'
      )
    case 'decision-reopened':
      return translate(
        'components.fork-workstreams.chat.activityDecisionReopened',
        'Reopened a decision'
      )
    case 'rule-changed':
      return translate(
        'components.fork-workstreams.chat.activityRuleChanged',
        'Changed a standing rule'
      )
    case 'liaison-restarted':
      return translate(
        'components.fork-workstreams.chat.activityLiaisonRestarted',
        'Restarted the liaison'
      )
    case 'liaison-toggled':
      return translate(
        'components.fork-workstreams.chat.activityLiaisonToggled',
        'Turned the liaison on or off'
      )
  }
}

/** A quiet line in the orchestrator's chat where the workstream did something. */
export function WorkstreamActivityRow({ entry }: { entry: ActivityEntry }): React.JSX.Element {
  const requested = entry.liaisonKind ?? entry.kind
  const kind: ActivityKind = KNOWN_ACTIVITY_KINDS.has(requested) ? requested : 'milestone'
  const Glyph = GLYPH_BY_KIND[kind]
  return (
    <div
      role="status"
      data-chat-row="workstream-activity"
      data-activity-kind={kind}
      className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint"
    >
      <Glyph aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
      <span className="min-w-0 truncate">
        <b className="font-semibold text-chat-foreground">{verbOf(kind)}</b>
        {entry.summary !== '' && <span>{` ${entry.summary}`}</span>}
      </span>
    </div>
  )
}
