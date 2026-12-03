import { useMemo, useState } from 'react'
import { Archive, FileText, FolderOpen, GitBranch, Workflow } from 'lucide-react'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '../../../../shared/execution-host'
import { formatAgentTypeLabel } from '../../../../shared/agent-type-label'
import { isTerminalAskStatus } from '../../../../shared/fork-ask-question-tool/ask-answer-envelope'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import type {
  Workstream,
  WorkstreamDocKind
} from '../../../../shared/fork-workstreams/workstream-types'
import { AgentStateDot, type AgentDotState } from '@/components/AgentStateDot'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import {
  selectWorkstreamHomeHostId,
  selectWorkstreamLiaisonCapable,
  selectWorkstreamMemberSessions,
  type WorkstreamMemberSession
} from '@/fork-workstreams/workstream-selectors'
import type { CloseWorkstreamModalData } from '@/fork-workstreams/workstreams-slice'
import { translate } from '@/i18n/i18n'
import { detectLanguage } from '@/lib/language-detect'
import { cn } from '@/lib/utils'
import { revealTerminalPane } from '@/lib/reveal-terminal-pane'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { useAppStore } from '@/store'
import { issuesTargetKey } from '@/store/slices/issues'
import { useFocusedWorkstreamId } from './workstream-activity-item'
import { WorkstreamTodos, type WorkstreamTodoOwner } from './WorkstreamTodos'

const NO_SESSIONS: readonly WorkstreamMemberSession[] = []

const CONTEXT_DOCS: readonly { doc: WorkstreamDocKind; fileName: string }[] = [
  { doc: 'brief', fileName: 'brief.md' },
  { doc: 'plan', fileName: 'plan.md' },
  { doc: 'log', fileName: 'log.md' }
]

const DOT_STATE_BY_PHASE: Record<WorkstreamMemberSession['phase'], AgentDotState> = {
  'needs-you': 'waiting',
  working: 'working',
  done: 'done',
  idle: 'idle'
}

function phaseLabel(phase: WorkstreamMemberSession['phase']): string {
  switch (phase) {
    case 'needs-you':
      return translate('components.fork-workstreams.panel.phaseNeedsYou', 'needs you')
    case 'working':
      return translate('components.fork-workstreams.panel.phaseWorking', 'working')
    case 'done':
      return translate('components.fork-workstreams.panel.phaseDone', 'done')
    case 'idle':
      return translate('components.fork-workstreams.panel.phaseIdle', 'idle')
  }
}

function remoteHostLabel(hostId: string): string | null {
  const parsed = parseExecutionHostId(hostId)
  if (!parsed || parsed.kind === 'local') {
    return null
  }
  return parsed.kind === 'ssh' ? parsed.targetId : parsed.environmentId
}

function repoLabel(repoIdentity: string | null): string | null {
  // a repo with no remote has a host-local `repo:<id>@<host>` identity that names nothing readable
  if (!repoIdentity || repoIdentity.startsWith('repo:')) {
    return null
  }
  return repoIdentity.split('/').findLast((segment) => segment !== '') ?? null
}

function activateWorkspaceKey(workspaceKey: string, hostId: string): boolean {
  const scope = parseWorkspaceKey(workspaceKey)
  const parsedHost = parseExecutionHostId(hostId)
  return (
    activateAndRevealWorkspace(
      scope?.type === 'worktree' ? scope.worktreeId : workspaceKey,
      parsedHost && parsedHost.kind !== 'local' ? { executionHostId: parsedHost.id } : undefined
    ) !== false
  )
}

function openSession(session: WorkstreamMemberSession): void {
  const scope = parseWorkspaceKey(session.workspaceKey)
  const pane = parsePaneKey(session.paneKey)
  const parsedHost = parseExecutionHostId(session.hostId)
  if (scope?.type === 'worktree' && pane) {
    const revealed = revealTerminalPane({
      worktreeId: scope.worktreeId,
      tabId: pane.tabId,
      leafId: pane.leafId,
      executionHostId: parsedHost && parsedHost.kind !== 'local' ? parsedHost.id : null
    })
    if (revealed) {
      return
    }
  }
  activateWorkspaceKey(session.workspaceKey, session.hostId)
}

function openDoc(workstream: Workstream, fileName: string): void {
  const { home } = workstream
  if (!activateWorkspaceKey(home.workspaceKey, home.hostId)) {
    return
  }
  const filePath = `${home.folderPath}/${fileName}`
  const host = parseExecutionHostId(home.hostId)
  useAppStore.getState().openFile({
    filePath,
    relativePath: fileName,
    worktreeId: home.workspaceKey,
    runtimeEnvironmentId: host?.kind === 'runtime' ? host.environmentId : null,
    language: detectLanguage(filePath),
    mode: 'edit'
  })
}

function openHomeFolder(workstream: Workstream): void {
  const { home } = workstream
  if (parseExecutionHostId(home.hostId)?.kind === 'local') {
    void window.api.shell.openPath(home.folderPath, LOCAL_EXECUTION_HOST_ID)
    return
  }
  activateWorkspaceKey(home.workspaceKey, home.hostId)
}

function SectionHeading({ title, count }: { title: string; count?: number }): React.JSX.Element {
  return (
    <div className="flex items-baseline gap-2">
      <h3 className="text-[12px] font-semibold text-foreground">{title}</h3>
      {count === undefined ? null : (
        <span className="text-[11px] text-muted-foreground">{count}</span>
      )}
    </div>
  )
}

function PanelRow({
  onClick,
  leading,
  title,
  subtitle,
  trailing,
  trailingAttention
}: {
  onClick: () => void
  leading: React.ReactNode
  title: string
  subtitle?: string
  trailing?: string
  trailingAttention?: boolean
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="flex size-4 shrink-0 items-center justify-center">{leading}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[12px] text-foreground">{title}</span>
        {subtitle ? (
          <span className="block truncate text-[11px] text-muted-foreground">{subtitle}</span>
        ) : null}
      </span>
      {trailing ? (
        <span
          className={cn(
            'shrink-0 text-[11px] text-muted-foreground',
            trailingAttention && 'text-agent-question-text'
          )}
        >
          {trailing}
        </span>
      ) : null}
    </button>
  )
}

function LiaisonOptIn({ workstreamId }: { workstreamId: string }): React.JSX.Element {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  const turnOn = (): void => {
    setPending(true)
    setFailed(false)
    // the mutation refetches the record from its owner, so the dashboard never opens onto stale settings
    useAppStore
      .getState()
      .runWorkstreamMutation(workstreamId, 'setLiaisonEnabled', { id: workstreamId, enabled: true })
      .then(() => useAppStore.getState().openWorkstreamDashboard(workstreamId))
      .catch(() => setFailed(true))
      .finally(() => setPending(false))
  }

  return (
    <div className="mt-2 flex flex-col items-start gap-1.5">
      <Button type="button" variant="outline" size="sm" disabled={pending} onClick={turnOn}>
        {translate('components.fork-workstreams.panel.turnOnLiaison', 'Turn on liaison')}
      </Button>
      {failed ? (
        <Badge variant="destructive" role="alert">
          {translate(
            'components.fork-workstreams.panel.turnOnLiaisonFailed',
            'Couldn’t turn on the liaison'
          )}
        </Badge>
      ) : null}
    </div>
  )
}

function WorkstreamHeader({
  workstream,
  liveWorkerCount
}: {
  workstream: Workstream
  liveWorkerCount: number
}): React.JSX.Element {
  const { tracker, settings } = workstream
  const cap = settings.workerCap
  const liaisonCapable = useAppStore((state) =>
    selectWorkstreamLiaisonCapable(state, selectWorkstreamHomeHostId(state, workstream))
  )
  const openIssuesPage = useAppStore((state) => state.openIssuesPage)
  const selectIssue = useAppStore((state) => state.selectIssue)
  const openQuirkyIssue = (issueKey: string): void => {
    const groupId = workstream.home.projectGroupId
    if (!groupId) {
      openIssuesPage()
      return
    }
    // the dialog links issues from the local store, so the page opens on the local host
    const target = { group: groupId }
    selectIssue(issuesTargetKey(undefined, target), issueKey)
    openIssuesPage({ target })
  }
  return (
    <header className="border-b border-border px-3 py-3">
      <div className="flex items-center gap-2">
        <Workflow className="size-4 shrink-0 text-foreground" aria-hidden="true" />
        <h2 className="min-w-0 truncate text-[13px] font-semibold text-foreground">
          {workstream.name}
        </h2>
        {tracker ? (
          <span className="shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-muted-foreground/70">
            {tracker.provider}
          </span>
        ) : null}
      </div>
      {tracker?.url ? (
        <button
          type="button"
          onClick={() => void window.api.shell.openUrl(tracker.url)}
          className="mt-1.5 block max-w-full truncate rounded text-left text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {tracker.key} · {tracker.title}
        </button>
      ) : tracker?.provider === 'quirky' ? (
        <button
          type="button"
          onClick={() => openQuirkyIssue(tracker.key)}
          className="mt-1.5 block max-w-full truncate rounded text-left text-[11px] text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          {tracker.key} · {tracker.title}
        </button>
      ) : tracker ? (
        <p className="mt-1.5 truncate text-[11px] text-muted-foreground">
          {tracker.key} · {tracker.title}
        </p>
      ) : null}
      <div className="mt-1 flex items-center gap-1 font-mono text-[11px] text-muted-foreground">
        <GitBranch className="size-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{workstream.branchBase}</span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {translate('components.fork-workstreams.panel.workers', 'Workers {{live}} of {{cap}}', {
            live: liveWorkerCount,
            cap
          })}
        </span>
        <Progress
          value={cap > 0 ? Math.min(100, (liveWorkerCount / cap) * 100) : 0}
          aria-label={translate('components.fork-workstreams.panel.workersUsage', 'Worker usage')}
          className="h-1"
        />
      </div>
      {liaisonCapable && settings.liaisonEnabled !== true ? (
        <LiaisonOptIn workstreamId={workstream.id} />
      ) : null}
    </header>
  )
}

function WorkstreamSessions({
  workstream,
  sessions
}: {
  workstream: Workstream
  sessions: readonly WorkstreamMemberSession[]
}): React.JSX.Element {
  const { orchestrator, home } = workstream
  const orchestratorSession = sessions.find(
    (session) => session.sessionId === orchestrator.agentSessionId
  )
  const workers = sessions.filter((session) => session !== orchestratorSession)
  const orchestratorPhase = orchestratorSession?.phase ?? 'idle'
  const orchestratorDot: AgentDotState =
    orchestrator.state === 'stopped' ? 'idle' : DOT_STATE_BY_PHASE[orchestratorPhase]
  const orchestratorTrailing =
    orchestrator.state === 'running'
      ? phaseLabel(orchestratorPhase)
      : orchestrator.state === 'stopped'
        ? translate('components.fork-workstreams.panel.orchestratorStopped', 'stopped')
        : orchestrator.state === 'starting'
          ? translate('components.fork-workstreams.panel.orchestratorStarting', 'starting')
          : translate('components.fork-workstreams.panel.orchestratorRestarting', 'restarting')
  const orchestratorSubtitle = [
    formatAgentTypeLabel(orchestrator.agent),
    orchestrator.model,
    remoteHostLabel(home.hostId) ??
      translate('components.fork-workstreams.panel.hostLocal', 'local')
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <section
      className="border-b border-border px-3 py-3"
      aria-label={translate('components.fork-workstreams.panel.sessions', 'Sessions')}
    >
      <SectionHeading
        title={translate('components.fork-workstreams.panel.sessions', 'Sessions')}
        count={workers.length + 1}
      />
      <div className="mt-1.5">
        <PanelRow
          onClick={() => {
            activateWorkspaceKey(home.workspaceKey, home.hostId)
          }}
          leading={<AgentStateDot state={orchestratorDot} />}
          title={translate('components.fork-workstreams.panel.orchestrator', 'Orchestrator')}
          subtitle={orchestratorSubtitle}
          trailing={orchestratorTrailing}
          trailingAttention={orchestratorPhase === 'needs-you'}
        />
        {workers.map((session) => {
          const member = workstream.members.find(
            (candidate) => candidate.workspaceKey === session.workspaceKey
          )
          return (
            <PanelRow
              key={`${session.hostId}:${session.paneKey}`}
              onClick={() => openSession(session)}
              leading={<AgentStateDot state={DOT_STATE_BY_PHASE[session.phase]} />}
              title={session.label}
              subtitle={[
                repoLabel(member?.repoIdentity ?? null),
                formatAgentTypeLabel(session.agent),
                remoteHostLabel(session.hostId)
              ]
                .filter(Boolean)
                .join(' · ')}
              trailing={phaseLabel(session.phase)}
              trailingAttention={session.phase === 'needs-you'}
            />
          )
        })}
      </div>
    </section>
  )
}

function WorkstreamContext({ workstream }: { workstream: Workstream }): React.JSX.Element {
  return (
    <section
      className="border-b border-border px-3 py-3"
      aria-label={translate('components.fork-workstreams.panel.context', 'Context')}
    >
      <div className="flex items-center justify-between">
        <SectionHeading
          title={translate('components.fork-workstreams.panel.context', 'Context')}
          count={CONTEXT_DOCS.length}
        />
        <button
          type="button"
          onClick={() => openHomeFolder(workstream)}
          title={translate('components.fork-workstreams.panel.openFolder', 'Open folder')}
          aria-label={translate('components.fork-workstreams.panel.openFolder', 'Open folder')}
          className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <FolderOpen className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="mt-1.5">
        {CONTEXT_DOCS.map(({ doc, fileName }) => (
          <PanelRow
            key={doc}
            onClick={() => openDoc(workstream, fileName)}
            leading={<FileText className="size-3.5 text-muted-foreground" aria-hidden="true" />}
            title={fileName}
          />
        ))}
      </div>
    </section>
  )
}

/** Right-sidebar tab for the focused workspace's workstream: header, todos, sessions and docs. */
export default function WorkstreamPanel(): React.JSX.Element {
  const workstreamId = useFocusedWorkstreamId()
  const workstream = useAppStore((state) =>
    workstreamId ? state.workstreamsById[workstreamId] : undefined
  )
  const liveWorkerCount = useAppStore((state) =>
    workstreamId ? (state.liveWorkerCountById[workstreamId] ?? 0) : 0
  )
  const sessions = useAppStore((state) =>
    workstreamId ? selectWorkstreamMemberSessions(state, workstreamId) : NO_SESSIONS
  )
  const pendingAsksByPaneKey = useAppStore((state) => state.pendingAsksByPaneKey)
  const openModal = useAppStore((state) => state.openModal)

  const owners = useMemo(() => {
    const byId = new Map<string, WorkstreamTodoOwner>()
    for (const session of sessions) {
      byId.set(session.sessionId, {
        label: session.label,
        waiting: (pendingAsksByPaneKey[session.paneKey] ?? []).some(
          (ask) => !isTerminalAskStatus(ask.status)
        )
      })
    }
    const orchestratorId = workstream?.orchestrator.agentSessionId
    if (orchestratorId) {
      byId.set(orchestratorId, {
        label: translate('components.fork-workstreams.panel.orchestrator', 'Orchestrator'),
        waiting: byId.get(orchestratorId)?.waiting ?? false
      })
    }
    return byId
  }, [sessions, pendingAsksByPaneKey, workstream?.orchestrator.agentSessionId])

  if (!workstream) {
    return (
      <div className="px-3 py-4 text-[12px] text-muted-foreground">
        {translate(
          'components.fork-workstreams.panel.notInWorkstream',
          'This workspace is not part of a workstream.'
        )}
      </div>
    )
  }

  const closeData: CloseWorkstreamModalData = { workstreamId: workstream.id }
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-sleek">
      <WorkstreamHeader workstream={workstream} liveWorkerCount={liveWorkerCount} />
      <WorkstreamTodos workstreamId={workstream.id} todos={workstream.todos} owners={owners} />
      <WorkstreamSessions workstream={workstream} sessions={sessions} />
      <WorkstreamContext workstream={workstream} />
      <div className="px-3 py-3">
        <Button
          variant="outline"
          size="sm"
          className="w-full"
          onClick={() => openModal('close-workstream', closeData)}
        >
          <Archive className="size-3.5" aria-hidden="true" />
          {translate('components.fork-workstreams.panel.close', 'Close workstream…')}
        </Button>
      </div>
    </div>
  )
}
