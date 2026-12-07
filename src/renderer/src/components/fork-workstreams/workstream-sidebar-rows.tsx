import React from 'react'
import { Archive, Check, ChevronDown, ChevronRight, Plus, Workflow } from 'lucide-react'
import { AgentStateDot, type AgentDotState } from '@/components/AgentStateDot'
import { AgentWorkingSpinner } from '@/components/AgentWorkingSpinner'
import { AgentQuestionIcon } from '@/components/AgentQuestionIcon'
import { Badge } from '@/components/ui/badge'
import { RepoBadgeMark } from '@/components/repo/RepoBadgeLabel'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { formatAgentTypeLabel } from '../../../../shared/agent-type-label'
import type { FolderWorkspace, WorkspaceKey } from '../../../../shared/folder-workspace-types'
import type { RollupSessionPhase } from '../../../../shared/fork-workstreams/workstream-rollup'
import type {
  Workstream,
  WorkstreamRollup
} from '../../../../shared/fork-workstreams/workstream-types'
import type { Repo } from '../../../../shared/repo-types'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import type { Worktree } from '../../../../shared/worktree/types'
import { WorkstreamMemberContextMenu } from './WorkstreamMembershipMenuItems'
import { workstreamMemberLabel } from './workstream-member-label'
import type { WorkstreamMemberSession } from '@/fork-workstreams/workstream-selectors'
import type { WorkstreamRowSignal } from '@/fork-workstreams/workstream-question-selectors'

export type WorkstreamMemberRowModel = {
  key: string
  workspaceKey: WorkspaceKey
  hostId: string
  repoName: string
  repoColor: string | null
  label: string
  phase: RollupSessionPhase
  trailing: string | null
}

const PHASE_PRIORITY: Record<RollupSessionPhase, number> = {
  'needs-you': 3,
  working: 2,
  done: 1,
  idle: 0
}

const DOT_STATE_BY_PHASE: Record<RollupSessionPhase, AgentDotState> = {
  'needs-you': 'waiting',
  working: 'working',
  done: 'done',
  idle: 'idle'
}

/** The state a workstream header shows: anything waiting on you outranks work in flight. */
export function workstreamHeaderPhase(
  rollup: WorkstreamRollup,
  needsYou: number = rollup.needsYou
): RollupSessionPhase {
  if (needsYou > 0) {
    return 'needs-you'
  }
  return rollup.working > 0 ? 'working' : 'idle'
}

/** Id the activation actions take: a bare worktree id, or the `folder:` key for folder workspaces. */
export function workspaceIdFromKey(workspaceKey: string): string {
  const scope = parseWorkspaceKey(workspaceKey)
  return scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
}

/**
 * One row per member workspace, grouped by repo name so a repo's members sit together.
 * A member whose workspace is not in the catalog still renders from the snapshot on the record.
 */
export function buildWorkstreamMemberRows(args: {
  workstream: Pick<Workstream, 'members'>
  sessions: readonly WorkstreamMemberSession[]
  repoById: ReadonlyMap<string, Repo>
  worktreeById: ReadonlyMap<string, Worktree>
  folderWorkspaces: readonly FolderWorkspace[]
}): WorkstreamMemberRowModel[] {
  const { workstream, sessions, repoById, worktreeById, folderWorkspaces } = args
  const rows = workstream.members.map((member): WorkstreamMemberRowModel => {
    const scope = parseWorkspaceKey(member.workspaceKey)
    const worktree = scope?.type === 'worktree' ? worktreeById.get(scope.worktreeId) : undefined
    const folder =
      scope?.type === 'folder'
        ? folderWorkspaces.find((candidate) => candidate.id === scope.folderWorkspaceId)
        : undefined
    const repo = worktree ? repoById.get(worktree.repoId) : undefined
    const memberSessions = sessions.filter(
      (session) => session.workspaceKey === member.workspaceKey && session.hostId === member.hostId
    )
    let phase: RollupSessionPhase = 'idle'
    for (const session of memberSessions) {
      if (PHASE_PRIORITY[session.phase] > PHASE_PRIORITY[phase]) {
        phase = session.phase
      }
    }
    const active = memberSessions.find((session) => session.phase !== 'idle') ?? memberSessions[0]
    return {
      key: `${member.hostId}\u0000${member.workspaceKey}`,
      workspaceKey: member.workspaceKey,
      hostId: member.hostId,
      repoName:
        repo?.displayName ??
        member.repoIdentity ??
        (folder
          ? translate('components.fork-workstreams.sidebar.folderChip', 'folder')
          : translate('components.fork-workstreams.sidebar.unknownRepoChip', 'unknown')),
      repoColor: repo?.badgeColor ?? null,
      label: workstreamMemberLabel({ member, worktreeById, folderWorkspaces }),
      phase,
      trailing: active ? formatAgentTypeLabel(active.agent) : null
    }
  })
  return rows.sort((a, b) => a.repoName.localeCompare(b.repoName) || a.label.localeCompare(b.label))
}

const ROW_CLASS =
  'group flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-xs text-foreground outline-none transition-colors hover:bg-worktree-sidebar-accent focus-visible:ring-1 focus-visible:ring-ring'

export function WorkstreamsSectionHeader(props: {
  onOpenArchive: () => void
  onNewWorkstream: () => void
}): React.JSX.Element {
  return (
    <div className="flex h-6 items-center gap-1.5 pl-3 pr-2" data-workstreams-section-header="">
      <span className="flex-1 truncate text-xs font-medium text-muted-foreground">
        {translate('components.fork-workstreams.sidebar.title', 'Workstreams')}
      </span>
      <HeaderIconButton
        label={translate('components.fork-workstreams.sidebar.archive', 'Archived workstreams')}
        onClick={props.onOpenArchive}
      >
        <Archive aria-hidden="true" />
      </HeaderIconButton>
      <HeaderIconButton
        label={translate('components.fork-workstreams.sidebar.new', 'New workstream')}
        onClick={props.onNewWorkstream}
        testId="new-ws-btn"
      >
        <Plus aria-hidden="true" />
      </HeaderIconButton>
    </div>
  )
}

function HeaderIconButton(props: {
  label: string
  onClick: () => void
  testId?: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      data-testid={props.testId}
      className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-worktree-sidebar-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-3.5"
      onClick={props.onClick}
    >
      {props.children}
    </button>
  )
}

export function WorkstreamsEmptyRow(props: { onNewWorkstream: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      data-testid="workstreams-empty-row"
      className={cn(ROW_CLASS, 'cursor-pointer pl-3 text-muted-foreground')}
      onClick={props.onNewWorkstream}
    >
      <Plus aria-hidden="true" />
      {translate('components.fork-workstreams.sidebar.new', 'New workstream')}
    </button>
  )
}

export function WorkstreamHeaderRow(props: {
  name: string
  rollup: WorkstreamRollup
  needsYou: number
  collapsed: boolean
  onSelect: () => void
  onToggle: () => void
}): React.JSX.Element {
  const { rollup, needsYou, collapsed } = props
  return (
    <div className="flex items-center" data-testid="ws-row">
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-label={
          collapsed
            ? translate('components.fork-workstreams.sidebar.expand', 'Expand workstream')
            : translate('components.fork-workstreams.sidebar.collapse', 'Collapse workstream')
        }
        data-testid="ws-toggle"
        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-3"
        onClick={props.onToggle}
      >
        {collapsed ? <ChevronRight aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
      </button>
      <button
        type="button"
        data-testid="ws-select"
        className={cn(ROW_CLASS, 'cursor-pointer pl-1 font-medium')}
        onClick={props.onSelect}
      >
        <AgentStateDot state={DOT_STATE_BY_PHASE[workstreamHeaderPhase(rollup, needsYou)]} />
        <span className="min-w-0 flex-1 truncate">{props.name}</span>
        <WorkstreamRollupBadges rollup={rollup} needsYou={needsYou} />
      </button>
    </div>
  )
}

function WorkstreamRollupBadges({
  rollup,
  needsYou
}: {
  rollup: WorkstreamRollup
  needsYou: number
}): React.JSX.Element {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-2xs tabular-nums">
      {needsYou > 0 && (
        <span
          data-testid="ws-rollup-needs-you"
          className="inline-flex items-center gap-0.5 text-agent-question"
        >
          <AgentQuestionIcon className="size-2.5" />?{needsYou}
        </span>
      )}
      {rollup.working > 0 && (
        <span
          data-testid="ws-rollup-working"
          className="inline-flex items-center gap-1 text-muted-foreground"
        >
          <span aria-hidden="true" className="block size-1.5 rounded-full bg-agent-working" />
          {rollup.working}
        </span>
      )}
      {rollup.done > 0 && (
        <span
          data-testid="ws-rollup-done"
          className="inline-flex items-center gap-0.5 text-agent-done"
        >
          <Check aria-hidden="true" className="size-2.5" />
          {rollup.done}
        </span>
      )}
    </span>
  )
}

function WorkstreamRowSignalMark({
  signal
}: {
  signal: WorkstreamRowSignal
}): React.JSX.Element | null {
  switch (signal.kind) {
    case 'needs-you': {
      const label = translate(
        'components.fork-workstreams.sidebar.dashboardNeedsYou',
        '{{count}} waiting on you',
        { count: signal.count }
      )
      return (
        <Badge
          variant="outline"
          data-testid="ws-row-signal"
          data-signal="needs-you"
          aria-label={label}
          title={label}
        >
          <span className="text-3xs tabular-nums text-agent-question-text">{signal.count}</span>
        </Badge>
      )
    }
    case 'liaison-down': {
      const label = translate(
        'components.fork-workstreams.sidebar.dashboardLiaisonDown',
        'liaison not running'
      )
      return (
        <span
          role="img"
          data-testid="ws-row-signal"
          data-signal="liaison-down"
          aria-label={label}
          title={label}
          className="block size-1.5 shrink-0 rounded-full bg-agent-failed"
        />
      )
    }
    case 'working':
      return (
        <span data-testid="ws-row-signal" data-signal="working" className="shrink-0">
          <AgentWorkingSpinner className="size-1.5" />
        </span>
      )
    case 'idle':
      return null
  }
}

/** The workstream's child row that opens its dashboard, or its orchestrator on a host without the liaison. */
export function WorkstreamDashboardRow(props: {
  signal: WorkstreamRowSignal
  label: string
  onSelect: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-testid="ws-dashboard-row"
      className={cn(ROW_CLASS, 'cursor-pointer pl-7')}
      onClick={props.onSelect}
    >
      <Workflow aria-hidden="true" className="size-3 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      <WorkstreamRowSignalMark signal={props.signal} />
    </button>
  )
}

export function WorkstreamMemberRow(props: {
  model: WorkstreamMemberRowModel
  onSelect: () => void
}): React.JSX.Element {
  const { model } = props
  return (
    <WorkstreamMemberContextMenu workspaceKey={model.workspaceKey} hostId={model.hostId}>
      <button
        type="button"
        data-testid="ws-member-row"
        className={cn(ROW_CLASS, 'cursor-pointer pl-7')}
        onClick={props.onSelect}
      >
        <AgentStateDot state={DOT_STATE_BY_PHASE[model.phase]} />
        <span
          data-testid="ws-member-repo-chip"
          className="flex max-w-[6rem] shrink-0 items-center gap-1.5 rounded-[4px] border border-border bg-accent px-1.5 py-0.5 dark:border-border/60 dark:bg-accent/50"
        >
          <RepoBadgeMark color={model.repoColor} />
          <span className="truncate text-3xs font-semibold lowercase leading-none">
            {model.repoName}
          </span>
        </span>
        <span className="min-w-0 flex-1 truncate">{model.label}</span>
        {model.trailing && (
          <span className="shrink-0 text-2xs text-muted-foreground">{model.trailing}</span>
        )}
      </button>
    </WorkstreamMemberContextMenu>
  )
}
