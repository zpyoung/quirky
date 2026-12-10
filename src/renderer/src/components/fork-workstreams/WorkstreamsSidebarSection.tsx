import React, { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { activateWorktreeFromSidebar } from '@/lib/sidebar-worktree-activation'
import { activateStructuredAgentSessionById } from '@/lib/structured-agent-session-tab-activation'
import { selectListedWorkstreams } from '@/fork-workstreams/one-off-run-selectors'
import {
  selectWorkstreamHasDashboard,
  selectWorkstreamHomeHostId,
  selectWorkstreamMemberSessions,
  selectWorkstreamRollup
} from '@/fork-workstreams/workstream-selectors'
import {
  selectWorkstreamQuestions,
  selectWorkstreamRowSignal
} from '@/fork-workstreams/workstream-question-selectors'
import { normalizeExecutionHostId } from '../../../../shared/execution-host'
import { workstreamQuestionTotal } from '../../../../shared/fork-workstreams/workstream-questions'
import type { Workstream } from '../../../../shared/fork-workstreams/workstream-types'
import type { Repo } from '../../../../shared/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  WorkstreamHeaderRow,
  WorkstreamDashboardRow,
  WorkstreamMemberRow,
  WorkstreamsEmptyRow,
  WorkstreamsSectionHeader,
  buildWorkstreamMemberRows,
  workspaceIdFromKey
} from './workstream-sidebar-rows'
import { openWorkstreamHome } from './workstream-home-navigation'

function collapseKeyFor(workstreamId: string): string {
  return `workstream:${workstreamId}`
}

function activateWorkspace(workspaceKey: string, hostId: string): void {
  void activateWorktreeFromSidebar(
    workspaceIdFromKey(workspaceKey),
    normalizeExecutionHostId(hostId) ?? undefined
  )
}

/** Brings the orchestrator's chat to the front in the workstream's home workspace and opens the Workstream tab. */
export function openWorkstreamOrchestrator(
  workstream: Workstream,
  rightSidebar: {
    setRightSidebarOpen: (open: boolean) => void
    setRightSidebarTab: (tab: 'workstream') => void
  }
): void {
  const { home, orchestrator } = workstream
  activateWorkspace(
    home.workspaceKey,
    selectWorkstreamHomeHostId(useAppStore.getState(), workstream)
  )
  if (orchestrator.agentSessionId) {
    activateStructuredAgentSessionById({
      worktreeId: workspaceIdFromKey(home.workspaceKey),
      sessionId: orchestrator.agentSessionId
    })
  }
  rightSidebar.setRightSidebarOpen(true)
  rightSidebar.setRightSidebarTab('workstream')
}

function WorkstreamGroup({ workstream }: { workstream: Workstream }): React.JSX.Element {
  const rollup = useAppStore((s) => selectWorkstreamRollup(s, workstream.id))
  const questions = useAppStore((s) => selectWorkstreamQuestions(s, workstream.id))
  const needsYou = workstreamQuestionTotal(rollup.needsYou, questions)
  const sessions = useAppStore((s) => selectWorkstreamMemberSessions(s, workstream.id))
  const repos = useAppStore((s) => s.repos)
  const worktreesByRepo = useAppStore((s) => s.worktreesByRepo)
  const folderWorkspaces = useAppStore((s) => s.folderWorkspaces)
  const collapsed = useAppStore((s) => s.collapsedGroups.has(collapseKeyFor(workstream.id)))
  const toggleCollapsedGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const setRightSidebarTab = useAppStore((s) => s.setRightSidebarTab)
  const setRightSidebarOpen = useAppStore((s) => s.setRightSidebarOpen)

  const memberRows = useMemo(() => {
    const repoById = new Map<string, Repo>(repos.map((repo) => [repo.id, repo]))
    const worktreeById = new Map<string, Worktree>()
    for (const worktrees of Object.values(worktreesByRepo)) {
      for (const worktree of worktrees) {
        worktreeById.set(worktree.id, worktree)
      }
    }
    return buildWorkstreamMemberRows({
      workstream,
      sessions,
      repoById,
      worktreeById,
      folderWorkspaces
    })
  }, [workstream, sessions, repos, worktreesByRepo, folderWorkspaces])

  const hasDashboard = useAppStore((s) => selectWorkstreamHasDashboard(s, workstream.id))
  const signal = useAppStore((s) => selectWorkstreamRowSignal(s, workstream))

  const openWorkstream = useCallback(
    () =>
      openWorkstreamHome(workstream, () => {
        openWorkstreamOrchestrator(workstream, { setRightSidebarOpen, setRightSidebarTab })
        return true
      }),
    [workstream, setRightSidebarOpen, setRightSidebarTab]
  )

  return (
    <div data-testid="ws-group" data-workstream-id={workstream.id}>
      <WorkstreamHeaderRow
        name={workstream.name}
        rollup={rollup}
        needsYou={needsYou}
        collapsed={collapsed}
        onSelect={openWorkstream}
        onToggle={() => toggleCollapsedGroup(collapseKeyFor(workstream.id))}
      />
      {!collapsed && (
        <>
          <WorkstreamDashboardRow
            signal={signal}
            label={
              hasDashboard
                ? translate('components.fork-workstreams.sidebar.dashboard', 'dashboard')
                : translate('components.fork-workstreams.sidebar.orchestrator', 'orchestrator')
            }
            onSelect={openWorkstream}
          />
          {memberRows.map((model) => (
            <WorkstreamMemberRow
              key={model.key}
              model={model}
              onSelect={() => activateWorkspace(model.workspaceKey, model.hostId)}
            />
          ))}
        </>
      )}
    </div>
  )
}

/** Active workstreams above the project list; members leave their repo groups via the diversion set. */
export default function WorkstreamsSidebarSection(): React.JSX.Element {
  const workstreams = useAppStore(selectListedWorkstreams)
  const openModal = useAppStore((s) => s.openModal)
  const setActiveView = useAppStore((s) => s.setActiveView)

  const openNewWorkstream = useCallback(() => openModal('new-workstream', {}), [openModal])
  const openArchive = useCallback(() => setActiveView('workstreams-archive'), [setActiveView])

  return (
    <section
      aria-label={translate('components.fork-workstreams.sidebar.title', 'Workstreams')}
      data-testid="ws-section"
      className="max-h-[40%] shrink-0 overflow-y-auto worktree-sidebar-scrollbar pb-1"
    >
      <WorkstreamsSectionHeader onOpenArchive={openArchive} onNewWorkstream={openNewWorkstream} />
      {workstreams.length === 0 ? (
        <WorkstreamsEmptyRow onNewWorkstream={openNewWorkstream} />
      ) : (
        workstreams.map((workstream) => (
          <WorkstreamGroup key={workstream.id} workstream={workstream} />
        ))
      )}
    </section>
  )
}
