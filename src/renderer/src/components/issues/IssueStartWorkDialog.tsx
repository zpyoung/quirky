import { useEffect, useMemo, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { useDetectedAgents, type AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { pickQuickWorkspaceAgent } from '@/lib/quick-workspace-agent-selection'
import { formatAgentTypeLabel } from '../../../../shared/agent-type-label'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../../../shared/execution-host'
import { getProjectIdentityKey } from '../../../../shared/project-host-setup-projection'
import { isTuiAgentEnabled } from '../../../../shared/tui-agent-selection'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/tui-agent-display-names'
import type { TuiAgent } from '../../../../shared/tui-agent'
import type { IssueDetail, IssueRecord } from '../../../../shared/issues/issue-types'
import { issuesClientTarget, issuesTargetKey } from '@/store/slices/issues'
import { issuesGet } from '@/runtime/runtime-issues-client'
import { getWorkstreamsBridge } from '@/fork-workstreams/workstreams-bridge-access'
import type { NewWorkstreamModalData } from '@/fork-workstreams/workstreams-slice'
import {
  buildIssueStartPrompt,
  isFolderProjectKey,
  issueStartWorkModes,
  suggestedIssueWorktreeName,
  type IssueStartWorkMode
} from './issue-start-work'
import {
  startIssueInExistingSession,
  startIssueInFolderWorkspace,
  startIssueInNewWorktree
} from './issue-start-work-actions'
import { IssueStartConflictError } from './issue-start-reservation'
import { IssueStartConflictNotice } from './IssueStartConflictNotice'
import { useOpenAutomationRoute } from './workflows/workflow-run-actions'
import { useIssueDialogTarget } from './use-issue-quick-create-target'
import { useIssueProjectSessions } from './use-issue-project-sessions'

function agentName(agent: TuiAgent): string {
  return TUI_AGENT_DISPLAY_NAMES[agent]
}

function StartWorkForm({
  issue,
  detail,
  targetKey,
  onClose
}: {
  issue: IssueRecord
  detail: IssueDetail | null
  targetKey: string
  onClose: () => void
}): React.JSX.Element {
  const repos = useAppStore((state) => state.repos)
  const settings = useAppStore((state) => state.settings)
  const targetState = useAppStore((state) => state.issuesTargets[targetKey])
  const openModal = useAppStore((state) => state.openModal)
  const folder = isFolderProjectKey(issue.projectKey)
  const repo = useMemo(
    () =>
      folder
        ? null
        : (repos.find(
            (candidate) => `project:${getProjectIdentityKey(candidate)}` === issue.projectKey
          ) ?? null),
    [repos, issue.projectKey, folder]
  )
  const modes = issueStartWorkModes(issue.projectKey).filter(
    (mode) => mode !== 'new-worktree' || repo !== null
  )
  const [mode, setMode] = useState<IssueStartWorkMode>(modes[0] ?? 'existing-session')
  const [name, setName] = useState(() => suggestedIssueWorktreeName(issue))
  const [promptDraft, setPromptDraft] = useState<string | null>(null)
  const [agentChoice, setAgentChoice] = useState<TuiAgent | null>(null)
  const [sessionChoice, setSessionChoice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<IssueStartConflictError | null>(null)
  const openAutomationRoute = useOpenAutomationRoute(targetKey)

  const repoHostId = repo ? getRepoExecutionHostId(repo) : undefined
  const repoHost = parseExecutionHostId(repoHostId)
  const hostEnvironmentId = repo
    ? repoHost?.kind === 'runtime'
      ? repoHost.environmentId
      : undefined
    : targetState?.environmentId
  const hostTarget = issuesClientTarget(hostEnvironmentId)
  const detectionTarget: AgentDetectionTarget =
    repoHost?.kind === 'ssh'
      ? { kind: 'ssh', connectionId: repoHost.targetId }
      : hostTarget.kind === 'environment'
        ? {
            kind: 'runtime',
            environmentId: hostTarget.environmentId,
            worktreeId: folder ? issue.projectKey : null
          }
        : { kind: 'local', ...(folder ? { worktreeId: issue.projectKey } : {}) }
  const { detectedIds } = useDetectedAgents(detectionTarget)
  const agents = useMemo(
    () =>
      (detectedIds ?? []).filter((agent) => isTuiAgentEnabled(agent, settings?.disabledTuiAgents)),
    [detectedIds, settings?.disabledTuiAgents]
  )
  const agent =
    agentChoice && agents.includes(agentChoice)
      ? agentChoice
      : pickQuickWorkspaceAgent(settings?.defaultTuiAgent, agents, settings?.disabledTuiAgents)

  const sessions = useIssueProjectSessions(issue.projectKey)
  const sessionKey = (worktreeId: string, paneKey: string): string => `${worktreeId}|${paneKey}`
  const selectedSession =
    sessions.find(
      (session) => sessionKey(session.worktreeId, session.target.paneKey) === sessionChoice
    ) ??
    sessions.find((session) => session.target.status === 'eligible') ??
    null

  const defaultPrompt = useMemo(
    () => buildIssueStartPrompt(issue, detail?.issue.id === issue.id ? detail.activity : []),
    [issue, detail]
  )
  const prompt = promptDraft ?? defaultPrompt
  const context = {
    issueId: issue.id,
    issueTarget: targetState?.target ?? {},
    issueEnvironmentId: targetState?.environmentId
  }

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    setConflict(null)
    try {
      await work()
      onClose()
    } catch (cause) {
      if (cause instanceof IssueStartConflictError) {
        setConflict(cause)
      } else {
        setError(cause instanceof Error ? cause.message : String(cause))
      }
    } finally {
      setBusy(false)
    }
  }

  const startNewWorktree = (): Promise<void> =>
    repo && agent
      ? run(() =>
          startIssueInNewWorktree(context, {
            hostTarget,
            repoId: repo.id,
            repoHostId,
            name: name.trim(),
            agent,
            prompt,
            sessionLabel: `${agentName(agent)} · ${name.trim()}`
          })
        )
      : Promise.resolve()

  const startInFolder = (): Promise<void> =>
    agent
      ? run(() =>
          startIssueInFolderWorkspace(context, {
            hostTarget,
            folderWorkspaceKey: issue.projectKey,
            agent,
            prompt,
            sessionLabel: agentName(agent)
          })
        )
      : Promise.resolve()

  const sendToSession = (): Promise<void> => {
    if (!selectedSession) {
      return Promise.resolve()
    }
    const { target, worktreeId, worktreeName } = selectedSession
    const label = target.agentType ? formatAgentTypeLabel(target.agentType) : target.tabTitle
    const worktree = folder ? undefined : { worktreeId, name: worktreeName }
    return run(() =>
      startIssueInExistingSession(context, {
        worktreeId,
        target: target.messageTarget,
        agent: target.agentType ?? 'agent',
        prompt,
        sessionLabel: `${label} · ${worktreeName}`,
        ...(worktree ? { worktree } : {})
      })
    )
  }

  // workstreams resolve the issue in this host's store, so a paired host's issue can't seed one
  const canStartWorkstream =
    targetState !== undefined &&
    targetState.environmentId === undefined &&
    getWorkstreamsBridge() !== null
  const startWorkstream = (): void => {
    const data: NewWorkstreamModalData = {
      quirkyIssue: { id: issue.id, title: issue.title, status: issue.status }
    }
    onClose()
    openModal('new-workstream', data)
  }

  const agentPicker = (
    <div className="flex flex-col gap-1">
      <Label>{translate('issues.startWork.agent', 'Agent')}</Label>
      <Select
        value={agent ?? undefined}
        onValueChange={(value) => {
          const next = agents.find((candidate) => candidate === value)
          if (next) {
            setAgentChoice(next)
          }
        }}
      >
        <SelectTrigger aria-label={translate('issues.startWork.agent', 'Agent')}>
          <SelectValue placeholder={translate('issues.startWork.noAgent', 'No agent detected')} />
        </SelectTrigger>
        <SelectContent>
          {agents.map((candidate) => (
            <SelectItem key={candidate} value={candidate}>
              {agentName(candidate)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
  const promptField = (
    <div className="flex flex-col gap-1">
      <Label htmlFor="issue-start-work-prompt">
        {translate('issues.startWork.prompt', 'Prompt')}
      </Label>
      <Textarea
        id="issue-start-work-prompt"
        rows={6}
        value={prompt}
        onChange={(event) => setPromptDraft(event.target.value)}
      />
    </div>
  )

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {translate('issues.startWork.title', 'Start work on {{id}}', { id: issue.id })}
        </DialogTitle>
        <DialogDescription className="sr-only">
          {translate(
            'issues.startWork.description',
            'Start an agent on this issue in a new worktree, or send it to a session that is already open.'
          )}
        </DialogDescription>
      </DialogHeader>
      {modes.length > 1 ? (
        <Tabs
          value={mode}
          onValueChange={(value) =>
            setMode(value === 'new-worktree' ? 'new-worktree' : 'existing-session')
          }
        >
          <TabsList>
            <TabsTrigger value="new-worktree">
              {translate('issues.startWork.newWorktree', 'New worktree')}
            </TabsTrigger>
            <TabsTrigger value="existing-session">
              {translate('issues.startWork.existingSession', 'Send to open session')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
      ) : null}
      {mode === 'new-worktree' && repo ? (
        <>
          <div className="flex flex-col gap-1">
            <Label htmlFor="issue-start-work-name">
              {translate('issues.startWork.worktree', 'Worktree')}
            </Label>
            <Input
              id="issue-start-work-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          {agentPicker}
          {promptField}
        </>
      ) : (
        <>
          <ul
            aria-label={translate('issues.startWork.sessions', 'Open sessions')}
            className="flex flex-col"
          >
            {sessions.map((session) => {
              const value = sessionKey(session.worktreeId, session.target.paneKey)
              const label = session.target.agentType
                ? formatAgentTypeLabel(session.target.agentType)
                : session.target.tabTitle
              return (
                <li key={value}>
                  <label className="flex items-center gap-2 rounded-md px-2 py-1 text-[13px] hover:bg-accent">
                    <input
                      type="radio"
                      name="issue-start-work-session"
                      checked={
                        selectedSession !== null &&
                        value ===
                          sessionKey(selectedSession.worktreeId, selectedSession.target.paneKey)
                      }
                      disabled={session.target.status === 'disabled'}
                      onChange={() => setSessionChoice(value)}
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {label} · {session.worktreeName} · {session.target.tabTitle}
                    </span>
                    {session.target.disabledReason ? (
                      <span className="text-xs text-muted-foreground">
                        {session.target.disabledReason}
                      </span>
                    ) : null}
                  </label>
                </li>
              )
            })}
          </ul>
          {sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {translate('issues.startWork.noSessions', 'No agent is open in this project.')}
            </p>
          ) : null}
          {folder ? (
            <>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {translate('issues.startWork.folderAgent', 'Start an agent in this folder')}
              </p>
              {agentPicker}
              {promptField}
            </>
          ) : null}
        </>
      )}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {conflict ? (
        <IssueStartConflictNotice
          conflict={conflict}
          onOpenRun={(runId) => {
            onClose()
            openAutomationRoute({ kind: 'run', runId })
          }}
        />
      ) : null}
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">
          {translate('issues.startWork.movesToInProgress', 'Moves {{id}} to In Progress', {
            id: issue.id
          })}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" onClick={onClose}>
            {translate('issues.startWork.cancel', 'Cancel')}
          </Button>
          {canStartWorkstream ? (
            <Button variant="outline" disabled={busy} onClick={startWorkstream}>
              {translate('issues.startWork.startWorkstream', 'Start workstream')}
            </Button>
          ) : null}
          {mode === 'new-worktree' && repo ? (
            <Button
              disabled={busy || !agent || !name.trim()}
              onClick={() => void startNewWorktree()}
            >
              {translate('issues.startWork.start', 'Start')}
            </Button>
          ) : (
            <>
              {folder ? (
                <Button
                  variant="outline"
                  disabled={busy || !agent}
                  onClick={() => void startInFolder()}
                >
                  {translate('issues.startWork.startInFolder', 'Start agent')}
                </Button>
              ) : null}
              <Button disabled={busy || !selectedSession} onClick={() => void sendToSession()}>
                {translate('issues.startWork.send', 'Send')}
              </Button>
            </>
          )}
        </div>
      </div>
    </>
  )
}

/** Turns an issue into work; open while `requestIssueStartWork` has a request. */
export function IssueStartWorkDialog(): React.JSX.Element | null {
  const request = useAppStore((state) => state.issueStartWorkRequest)
  const dismiss = useAppStore((state) => state.dismissIssueStartWork)
  const retainIssuesTarget = useAppStore((state) => state.retainIssuesTarget)
  const dialogTarget = useIssueDialogTarget(request?.targetKey ?? null)
  const key = dialogTarget
    ? issuesTargetKey(dialogTarget.environmentId, {
        workspace: dialogTarget.target.workspace,
        project: dialogTarget.target.project,
        group: dialogTarget.target.group
      })
    : null
  const targetState = useAppStore((state) => (key ? state.issuesTargets[key] : undefined))
  const [detail, setDetail] = useState<IssueDetail | null>(null)
  const issueId = request?.issueId ?? null
  const workspace = dialogTarget?.target.workspace
  const project = dialogTarget?.target.project
  const group = dialogTarget?.target.group
  const environmentId = dialogTarget?.environmentId

  useEffect(() => {
    if (!issueId || (!workspace && !project && !group)) {
      return
    }
    return retainIssuesTarget({ workspace, project, group }, environmentId, 'full').release
  }, [issueId, workspace, project, group, environmentId, retainIssuesTarget])

  useEffect(() => {
    setDetail(null)
    if (!issueId || (!workspace && !project && !group)) {
      return
    }
    let cancelled = false
    issuesGet(issuesClientTarget(environmentId), {
      id: issueId,
      target: { workspace, project, group }
    })
      .then((loaded) => {
        if (!cancelled) {
          setDetail(loaded)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [issueId, workspace, project, group, environmentId])

  const issue =
    targetState?.issues.find((candidate) => candidate.id === issueId) ??
    (detail && detail.issue.id === issueId ? detail.issue : null)

  return (
    <Dialog open={request !== null} onOpenChange={(next) => (next ? undefined : dismiss())}>
      {request ? (
        <DialogContent className="sm:max-w-xl">
          {issue && key ? (
            <StartWorkForm
              key={issue.uid}
              issue={issue}
              detail={detail}
              targetKey={key}
              onClose={dismiss}
            />
          ) : (
            <DialogHeader>
              <DialogTitle>{translate('issues.startWork.loading', 'Start work')}</DialogTitle>
              <DialogDescription>
                {translate('issues.startWork.loadingBody', 'Loading the issue…')}
              </DialogDescription>
            </DialogHeader>
          )}
        </DialogContent>
      ) : null}
    </Dialog>
  )
}
