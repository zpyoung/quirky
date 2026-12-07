import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import AgentCombobox from '@/components/agent/AgentCombobox'
import { renderSmartWorkspaceNameField } from '@/components/new-workspace/smart-workspace-name-field-surface'
import type {
  SmartWorkspaceNameFieldProps,
  SmartWorkspaceNameSelection
} from '@/components/new-workspace/smart-workspace-name-field-model'
import { useSmartWorkspaceNameFieldController } from '@/components/new-workspace/use-smart-workspace-name-field-controller'
import { getWorkspaceAttachmentSourceContext } from '@/components/sidebar/workspace-attachment-source-result'
import { WorkspaceAttachmentSourceStatus } from '@/components/sidebar/WorkspaceAttachmentSourceStatus'
import { useDetectedAgents, type AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { translate } from '@/i18n/i18n'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { issuesGet, issuesStartWork, issuesUpdate } from '@/runtime/runtime-issues-client'
import { useAppStore } from '@/store'
import { issuesClientTarget } from '@/store/slices/issues'
import { parseBoundedSmartWorkspaceLinearIssueUrlIntent } from '../../../../shared/new-workspace/smart-workspace-linear-intent'
import type { GitHubWorkItem } from '../../../../shared/github/work-item-types'
import type { GitLabWorkItem } from '../../../../shared/gitlab-types'
import type { JiraIssue } from '../../../../shared/jira-types'
import type { LinearIssue } from '../../../../shared/linear/issue-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import {
  inferPipelineIssueKind,
  type PipelineTrackerKindInput
} from '../../../../shared/fork-workstreams/pipeline-tracker-kind'
import { ISSUE_KINDS, ISSUE_STATUSES, type IssueStatus } from '../../../../shared/issues/issue-types'
import { isGitRepoKind } from '../../../../shared/repo-kind'
import type { TuiAgent } from '../../../../shared/tui-agent'
import {
  DEFAULT_DISABLED_TUI_AGENTS,
  filterEnabledTuiAgents
} from '../../../../shared/tui-agent-selection'
import type {
  TrackerRef,
  Workstream,
  WorkstreamCreateParams
} from '../../../../shared/fork-workstreams/workstream-types'
import { getWorkstreamsBridge } from '../../fork-workstreams/workstreams-bridge-access'
import { selectWorkstreamPipelinesCapable } from '../../fork-workstreams/workstream-selectors'
import type { NewWorkstreamModalData } from '../../fork-workstreams/workstreams-slice'
import { issueStatusLabel } from '../issues/issue-display'
import { openWorkstreamHome } from './workstream-home-navigation'
import { PipelinePicker, resolvePipelineSelection, useHydratedPipelines } from './ChangePipelineDialog'

const LOCAL_AGENT_TARGET: AgentDetectionTarget = { kind: 'local' }
const ALREADY_LINKED_CODE = 'tracker_already_linked'

/** A matched tracker item: what `create` receives, what the field chip shows, and its status line. */
type TrackerSelection = {
  tracker: TrackerRef
  source: SmartWorkspaceNameSelection
  statusText: string
  kindInput: PipelineTrackerKindInput
}

function selectionOf(
  tracker: TrackerRef,
  kind: SmartWorkspaceNameSelection['kind'],
  statusText: string,
  kindInput: PipelineTrackerKindInput
): TrackerSelection {
  return {
    tracker,
    source: { kind, label: `${tracker.key} ${tracker.title}`, url: tracker.url },
    statusText,
    kindInput
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return ''
  }
}

// the repo path keeps keys unique across repos that reuse issue numbers
function gitHubKey(item: GitHubWorkItem): string {
  const match = /^\/([^/]+\/[^/]+)\/(?:issues|pull)\/\d+/.exec(pathOf(item.url))
  return `${match?.[1] ?? ''}#${item.number}`
}

function gitLabKey(item: GitLabWorkItem): string {
  const match = /^\/(.+?)\/-\/(?:issues|merge_requests)\/\d+/.exec(pathOf(item.url))
  return `${match?.[1] ?? ''}${item.type === 'mr' ? '!' : '#'}${item.number}`
}

function trackerSelectionFromGitHub(item: GitHubWorkItem): TrackerSelection {
  return selectionOf(
    { provider: 'github', key: gitHubKey(item), url: item.url, title: item.title },
    item.type === 'pr' ? 'github-pr' : 'github-issue',
    item.state,
    { provider: 'github', labels: item.labels }
  )
}

function trackerSelectionFromGitLab(item: GitLabWorkItem): TrackerSelection {
  return selectionOf(
    { provider: 'gitlab', key: gitLabKey(item), url: item.url, title: item.title },
    item.type === 'mr' ? 'gitlab-mr' : 'gitlab-issue',
    item.state,
    { provider: 'gitlab', labels: item.labels }
  )
}

function trackerSelectionFromLinear(issue: LinearIssue): TrackerSelection {
  return selectionOf(
    { provider: 'linear', key: issue.identifier, url: issue.url, title: issue.title },
    'linear',
    issue.state.name,
    { provider: 'linear', labels: issue.labels }
  )
}

function trackerSelectionFromJira(issue: JiraIssue): TrackerSelection {
  return selectionOf(
    { provider: 'jira', key: issue.key, url: issue.url, title: issue.title },
    'jira',
    issue.status.name,
    { provider: 'jira', issueType: issue.issueType?.name ?? null }
  )
}
type QuirkyIssueSeed = NonNullable<NewWorkstreamModalData['quirkyIssue']>
const NOT_STARTED_ISSUE_STATUSES: ReadonlySet<IssueStatus> = new Set(['triage', 'backlog', 'todo'])
const OPEN_ISSUE_STATUSES: ReadonlySet<IssueStatus> = new Set([
  ...NOT_STARTED_ISSUE_STATUSES,
  'in_progress'
])

function issueStatusOf(value: unknown): IssueStatus | null {
  return ISSUE_STATUSES.find((status) => status === value) ?? null
}

function quirkyIssueSeedOf(value: unknown): QuirkyIssueSeed | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const id: unknown = Reflect.get(value, 'id')
  const title: unknown = Reflect.get(value, 'title')
  const status = issueStatusOf(Reflect.get(value, 'status'))
  const rawKind: unknown = Reflect.get(value, 'kind')
  const kind = ISSUE_KINDS.find((candidate) => candidate === rawKind)
  return typeof id === 'string' && typeof title === 'string' && status !== null
    ? { id, title, status, ...(kind ? { kind } : {}) }
    : null
}

function issueMovesToInProgress(issue: QuirkyIssueSeed | null): issue is QuirkyIssueSeed {
  return issue !== null && NOT_STARTED_ISSUE_STATUSES.has(issue.status)
}

// the issue store lives on the host that runs `create`, so the key resolves there and needs no url
function trackerSelectionFromQuirkyIssue(issue: QuirkyIssueSeed): TrackerSelection {
  const tracker: TrackerRef = {
    provider: 'quirky',
    key: issue.id,
    url: '',
    title: issue.title,
    ...(issue.kind ? { issueKind: issue.kind } : {})
  }
  return selectionOf(tracker, 'quirky-issue', issueStatusLabel(issue.status), {
    provider: 'quirky',
    quirkyKind: issue.kind ?? null
  })
}
function orchestratorLaunched(workstream: Workstream): boolean {
  const { state } = workstream.orchestrator
  return state === 'running' || state === 'starting'
}

/**
 * Links the orchestrator to an issue as its work, or just moves it to in progress when no session
 * exists yet. The status is re-read here because the issue may have moved since the dialog opened.
 */
async function recordWorkstreamOnIssue(
  issue: QuirkyIssueSeed,
  workstream: Workstream
): Promise<void> {
  const client = issuesClientTarget(undefined)
  const { agent, agentSessionId } = workstream.orchestrator
  try {
    const { issue: current } = await issuesGet(client, { id: issue.id })
    if (agentSessionId && OPEN_ISSUE_STATUSES.has(current.status)) {
      await issuesStartWork(client, {
        id: issue.id,
        ifRevision: current.revision,
        agent,
        session: { agentSessionId },
        sessionLabel: `${workstream.name} · orchestrator`
      })
    } else if (NOT_STARTED_ISSUE_STATUSES.has(current.status)) {
      await issuesUpdate(client, {
        id: issue.id,
        status: 'in_progress',
        ifRevision: current.revision
      })
    }
  } catch (error) {
    console.warn(`[workstreams] couldn't record the workstream on ${issue.id}`, error)
    toast.error(
      translate(
        'components.fork-workstreams.dialogs.newWorkstream.issueStatusNotUpdated',
        'The workstream was created, but {{id}} couldn’t be updated. Update the issue yourself.',
        { id: issue.id }
      )
    )
  }
}

type AlreadyLinked = { key: string; workstreamId: string | null }

// the bridge puts the workstream code in `data.reason`; the code and message are older spellings
function isTrackerAlreadyLinked(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const data: unknown = Reflect.get(error, 'data')
  const reason: unknown =
    typeof data === 'object' && data !== null ? Reflect.get(data, 'reason') : null
  const code: unknown = Reflect.get(error, 'code')
  const message: unknown = Reflect.get(error, 'message')
  return (
    reason === ALREADY_LINKED_CODE ||
    code === ALREADY_LINKED_CODE ||
    (typeof message === 'string' && message.includes(ALREADY_LINKED_CODE))
  )
}

function linkedWorkstreamId(error: unknown): string | null {
  const data: unknown =
    typeof error === 'object' && error !== null ? Reflect.get(error, 'data') : null
  const id: unknown =
    typeof data === 'object' && data !== null ? Reflect.get(data, 'workstreamId') : null
  return typeof id === 'string' && id !== '' ? id : null
}

function providerLabel(provider: TrackerRef['provider']): string {
  switch (provider) {
    case 'jira':
      return translate('components.fork-workstreams.dialogs.newWorkstream.providerJira', 'Jira')
    case 'linear':
      return translate('components.fork-workstreams.dialogs.newWorkstream.providerLinear', 'Linear')
    case 'github':
      return translate('components.fork-workstreams.dialogs.newWorkstream.providerGitHub', 'GitHub')
    case 'gitlab':
      return translate('components.fork-workstreams.dialogs.newWorkstream.providerGitLab', 'GitLab')
    case 'quirky':
      return translate('components.fork-workstreams.dialogs.newWorkstream.providerQuirky', 'Quirky')
  }
}

function useSelectableAgents() {
  const { detectedIds } = useDetectedAgents(LOCAL_AGENT_TARGET)
  const defaultAgent = useAppStore((s) => s.settings?.defaultTuiAgent ?? null)
  const disabledAgents = useAppStore(
    (s) => s.settings?.disabledTuiAgents ?? DEFAULT_DISABLED_TUI_AGENTS
  )
  const enabled = detectedIds ? filterEnabledTuiAgents(detectedIds, disabledAgents) : []
  const rank = (id: TuiAgent): number => (id === defaultAgent ? 0 : 1)
  const agents = getAgentCatalog()
    .filter((entry) => enabled.includes(entry.id))
    .sort((a, b) => rank(a.id) - rank(b.id))
  return { agents, defaultAgent }
}

function TrackerMatchPreview({
  selection,
  movesIssue
}: {
  selection: TrackerSelection
  movesIssue: boolean
}): React.JSX.Element {
  const { tracker, statusText } = selection
  const provider = providerLabel(tracker.provider)
  return (
    <div className="flex items-start gap-2.5 rounded-md border border-border bg-muted/30 p-3">
      <Badge variant="hostContext">{provider}</Badge>
      <div className="min-w-0 space-y-0.5 text-sm">
        <div className="break-words">
          <span className="font-medium">{tracker.key}</span> {tracker.title}
        </div>
        <div className="text-xs text-muted-foreground">
          {statusText ? `${provider} · ${statusText}` : provider}
        </div>
        <div className="pt-1 text-xs text-muted-foreground">
          {translate(
            'components.fork-workstreams.dialogs.newWorkstream.matchSeed',
            'Title, description and acceptance criteria seed brief.md.'
          )}
        </div>
        {movesIssue ? (
          <div className="text-xs text-muted-foreground">
            {translate('issues.startWork.movesToInProgress', 'Moves {{id}} to In Progress', {
              id: tracker.key
            })}
          </div>
        ) : null}
      </div>
    </div>
  )
}

type TrackerNameFieldProps = {
  fieldProps: SmartWorkspaceNameFieldProps
  selection: TrackerSelection | null
  onRetry: () => void
}

/** The shared smart name field plus the Linear URL status row; remounted by Retry so lookups re-run. */
function TrackerNameField({
  fieldProps,
  selection,
  onRetry
}: TrackerNameFieldProps): React.JSX.Element {
  const controller = useSmartWorkspaceNameFieldController(fieldProps)
  const linearUrlPending =
    selection === null && parseBoundedSmartWorkspaceLinearIssueUrlIntent(fieldProps.value) !== null
  return (
    <>
      {renderSmartWorkspaceNameField(controller)}
      {linearUrlPending ? (
        <WorkspaceAttachmentSourceStatus
          controller={controller}
          taskUrlProvider="linear"
          resolved={false}
          error={null}
          onRetry={onRetry}
        />
      ) : null}
    </>
  )
}

/** Starts a workstream from a name or a tracker item, with the orchestrator agent chosen up front. */
export default function NewWorkstreamDialog(): React.JSX.Element {
  const modalData = useAppStore((s) => s.modalData)
  const closeModal = useAppStore((s) => s.closeModal)
  const applyWorkstream = useAppStore((s) => s.applyWorkstream)
  const repos = useAppStore((s) => s.repos)
  const workstreamsById = useAppStore((s) => s.workstreamsById)
  const { agents, defaultAgent } = useSelectableAgents()
  const pipelinesCapable = useAppStore((s) =>
    selectWorkstreamPipelinesCapable(s, LOCAL_EXECUTION_HOST_ID)
  )
  const pipelines = useHydratedPipelines(pipelinesCapable)
  const gitRepos = useMemo(() => repos.filter(isGitRepoKind), [repos])
  const [name, setName] = useState(
    typeof modalData.trackerKey === 'string' ? modalData.trackerKey : ''
  )
  const [quirkyIssue] = useState(() => quirkyIssueSeedOf(modalData.quirkyIssue))
  const [selection, setSelection] = useState<TrackerSelection | null>(() =>
    quirkyIssue ? trackerSelectionFromQuirkyIssue(quirkyIssue) : null
  )
  const [repoId, setRepoId] = useState(gitRepos[0]?.id ?? '')
  const [pickedAgent, setPickedAgent] = useState<TuiAgent | null>(null)
  const [serverLinked, setServerLinked] = useState<AlreadyLinked | null>(null)
  const [createFailed, setCreateFailed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [retryGeneration, setRetryGeneration] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [pickedPipelineId, setPickedPipelineId] = useState<string | undefined>(undefined)
  const inferredKind = useMemo(() => inferPipelineIssueKind(selection?.kindInput ?? null), [selection])
  const { value: selectedPipelineValue, entry: selectedPipeline } = useMemo(
    () => resolvePipelineSelection(pipelines, pickedPipelineId, inferredKind),
    [pipelines, pickedPipelineId, inferredKind]
  )
  const agent =
    pickedAgent ??
    (defaultAgent && defaultAgent !== 'blank' && agents.some((entry) => entry.id === defaultAgent)
      ? defaultAgent
      : (agents[0]?.id ?? null))

  const anchorRepo = gitRepos.find((repo) => repo.id === repoId) ?? null
  const sourceContext = (provider: 'github' | 'gitlab' | 'linear' | 'jira') =>
    getWorkspaceAttachmentSourceContext(provider, anchorRepo ?? undefined, undefined)

  const trackerKey = selection?.tracker.key ?? serverLinked?.key ?? null
  const trackerProvider = selection?.tracker.provider ?? null
  const movesIssue = trackerProvider === 'quirky' && issueMovesToInProgress(quirkyIssue)
  const existingWorkstream = useMemo(() => {
    const linkedById = serverLinked?.workstreamId
      ? workstreamsById[serverLinked.workstreamId]
      : undefined
    if (linkedById) {
      return linkedById
    }
    const wanted = trackerKey?.toLowerCase()
    return wanted
      ? Object.values(workstreamsById).find(
          (workstream) =>
            workstream.archivedAt === null &&
            workstream.tracker?.key.toLowerCase() === wanted &&
            (trackerProvider === null || workstream.tracker.provider === trackerProvider)
        )
      : undefined
  }, [trackerKey, trackerProvider, serverLinked, workstreamsById])
  const linkedWorkstreamTarget = existingWorkstream?.id ?? serverLinked?.workstreamId ?? null
  const alreadyLinkedKey = linkedWorkstreamTarget || serverLinked ? trackerKey : null

  const canCreate =
    !submitting &&
    agent !== null &&
    alreadyLinkedKey === null &&
    (selection !== null || name.trim() !== '')

  const resetFeedback = (): void => {
    setServerLinked(null)
    setCreateFailed(false)
  }
  const select = (next: TrackerSelection): void => {
    resetFeedback()
    setSelection(next)
  }

  const openLinkedWorkstream = async (): Promise<void> => {
    if (existingWorkstream) {
      closeModal()
      openWorkstreamHome(existingWorkstream)
      return
    }
    const bridge = getWorkstreamsBridge()
    if (!bridge || !linkedWorkstreamTarget) {
      return
    }
    try {
      const { workstream } = await bridge.get({ id: linkedWorkstreamTarget })
      closeModal()
      openWorkstreamHome(workstream)
    } catch {
      setCreateFailed(true)
    }
  }

  const create = async (): Promise<void> => {
    const bridge = getWorkstreamsBridge()
    if (!canCreate || !agent) {
      return
    }
    if (!bridge) {
      setCreateFailed(true)
      return
    }
    const pipelineParams = pipelinesCapable
      ? { pipelineId: selectedPipeline?.id ?? null, anchorRepoId: anchorRepo?.id ?? null }
      : {}
    const params: WorkstreamCreateParams = selection
      ? { tracker: selection.tracker, orchestratorAgent: agent, ...pipelineParams }
      : { name: name.trim(), orchestratorAgent: agent, ...pipelineParams }
    resetFeedback()
    try {
      const { workstream } = await bridge.create(params)
      if (quirkyIssue && trackerProvider === 'quirky') {
        if (orchestratorLaunched(workstream)) {
          await recordWorkstreamOnIssue(quirkyIssue, workstream)
        } else {
          toast.error(
            translate(
              'components.fork-workstreams.dialogs.newWorkstream.orchestratorNotStarted',
              'The orchestrator didn’t start, so {{id}} was left as it was.',
              { id: quirkyIssue.id }
            )
          )
        }
      }
      await applyWorkstream(workstream.id)
      closeModal()
      openWorkstreamHome(workstream)
    } catch (error) {
      if (isTrackerAlreadyLinked(error)) {
        setServerLinked({
          key: selection?.tracker.key ?? name.trim(),
          workstreamId: linkedWorkstreamId(error)
        })
      } else {
        setCreateFailed(true)
      }
      setSubmitting(false)
    }
  }

  const fieldProps: SmartWorkspaceNameFieldProps = {
    repos: gitRepos,
    selectedRepo: anchorRepo,
    repoId,
    onRepoChange: setRepoId,
    value: name,
    onValueChange: (value) => {
      resetFeedback()
      setName(value)
    },
    onGitHubItemSelect: (item) => select(trackerSelectionFromGitHub(item)),
    onGitLabItemSelect: (item) => select(trackerSelectionFromGitLab(item)),
    onBranchSelect: () => undefined,
    onLinearIssueSelect: (issue) => select(trackerSelectionFromLinear(issue)),
    onJiraIssueSelect: (issue) => select(trackerSelectionFromJira(issue)),
    selectedSource: selection?.source ?? null,
    onClearSelectedSource: () => {
      resetFeedback()
      setSelection(null)
    },
    githubSourceContext: sourceContext('github'),
    gitlabSourceContext: sourceContext('gitlab'),
    linearSourceContext: sourceContext('linear'),
    jiraSourceContext: sourceContext('jira'),
    inputRef,
    onPlainEnter: () => void create(),
    branchesEnabled: false,
    repoBackedSourcesDisabled: gitRepos.length === 0,
    allowCrossRepoProjectAdd: false,
    crossRepoSwitchTarget: 'task-source'
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : closeModal())}>
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          inputRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{translate('components.fork-workstreams.dialogs.newWorkstream.title', 'New workstream')}</DialogTitle>
          <DialogDescription>
            {translate('components.fork-workstreams.dialogs.newWorkstream.description', 'Creates a workstream folder with brief.md, plan.md and log.md, and starts an orchestrator there. It creates worktrees as the work needs them.')}
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {translate('components.fork-workstreams.dialogs.newWorkstream.nameLabel', 'Name or ticket')}
          </label>
          <TrackerNameField
            key={retryGeneration}
            fieldProps={fieldProps}
            selection={selection}
            onRetry={() => setRetryGeneration((generation) => generation + 1)}
          />
          {alreadyLinkedKey ? (
            <p role="alert" className="text-xs text-destructive">
              {translate('components.fork-workstreams.dialogs.newWorkstream.alreadyLinked', '{{key}} already has a workstream.', { key: alreadyLinkedKey })}{' '}
              {linkedWorkstreamTarget ? (
                <button type="button" className="cursor-pointer underline underline-offset-2" onClick={() => void openLinkedWorkstream()}>
                  {translate('components.fork-workstreams.dialogs.newWorkstream.openExisting', 'Open {{name}}', { name: existingWorkstream?.name ?? alreadyLinkedKey })}
                </button>
              ) : null}
            </p>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              {translate('components.fork-workstreams.dialogs.newWorkstream.nameHint', 'Paste a ticket key or URL to start from the ticket.')}
            </p>
          )}
          {selection ? <TrackerMatchPreview selection={selection} movesIssue={movesIssue} /> : null}
        </div>
        {pipelinesCapable ? (
          <PipelinePicker
            id="new-workstream-pipeline-select"
            triggerTestId="pipeline-select"
            label={translate('components.fork-workstreams.pipelines.newWorkstream.label', 'Pipeline')}
            placeholder={translate('components.fork-workstreams.pipelines.newWorkstream.placeholder', 'Select a pipeline')}
            pipelines={pipelines}
            value={selectedPipelineValue}
            onValueChange={setPickedPipelineId}
            inferredKind={inferredKind}
            allowNone
            showStagePreview
          />
        ) : null}
        <div className="min-w-0 space-y-1.5">
          <label className="text-xs font-medium text-muted-foreground">
            {translate('components.fork-workstreams.dialogs.newWorkstream.agentLabel', 'Orchestrator')}
          </label>
          <AgentCombobox
            agents={agents}
            value={agent}
            onValueChange={setPickedAgent}
            defaultAgent={defaultAgent}
            allowBlankTerminal={false}
            triggerClassName="h-9 w-full min-w-0 border-input text-sm focus:border-ring focus:ring-[3px] focus:ring-ring/50"
            allowNarrowTrigger
          />
          <p className="text-[11px] text-muted-foreground">
            {translate('components.fork-workstreams.dialogs.newWorkstream.agentHint', 'Workers can use any agent you have enabled.')}
          </p>
        </div>
        {createFailed ? (
          <p role="alert" className="text-xs text-destructive">
            {translate('components.fork-workstreams.dialogs.newWorkstream.createFailed', 'Couldn’t create the workstream. Try again.')}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeModal}>
            {translate('components.fork-workstreams.dialogs.newWorkstream.cancel', 'Cancel')}
          </Button>
          <Button type="button" disabled={!canCreate} onClick={() => void create()}>
            {submitting
              ? translate('components.fork-workstreams.dialogs.newWorkstream.creating', 'Creating…')
              : translate('components.fork-workstreams.dialogs.newWorkstream.create', 'Create workstream')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
