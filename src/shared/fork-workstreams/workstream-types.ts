import type { HistoryState } from './pipeline-history'
import type { AgentLaunchOptionSelection } from '../fork-automation-launch-settings/agent-launch-overrides'
import type { IssueKind } from '../issues/issue-types'
import type { WorkflowOrigin } from '../issues/workflows/workflow-run-types'
import type { LiaisonAvatarRule } from '../avatar/avatar-rules'
import type { WorkspaceKey } from '../folder-workspace-types'
import type {
  Decision,
  DecisionFloor,
  DecisionOption,
  DecisionRefs,
  DecisionState,
  StandingRule,
  WorkstreamLiaison
} from './workstream-decision-types'
import type { LiaisonSummaryCallerReason, LiaisonSummaryVersion } from './liaison-summary-types'
import type {
  AuthorRecord,
  PipelineActivityKind,
  PipelineDefinition,
  PipelineRun
} from './workstream-pipeline-types'

export type {
  LiaisonSummaryCallerReason,
  LiaisonSummaryPart,
  LiaisonSummaryReason,
  LiaisonSummaryStamp,
  LiaisonSummaryVersion
} from './liaison-summary-types'

export type WorkstreamActor = 'user' | 'orchestrator' | 'liaison'

export type TrackerRef = {
  provider: 'jira' | 'linear' | 'github' | 'gitlab' | 'quirky'
  key: string
  /** '' for a Quirky issue, which has no web address */
  url: string
  title: string
  issueKind?: IssueKind
}

export type Member = {
  hostId: string
  workspaceKey: WorkspaceKey
  ownership: 'owned' | 'attached'
  repoIdentity: string | null
  branch: string | null
  addedAt: string
  addedBy: WorkstreamActor
}

export type TodoState = 'open' | 'in-progress' | 'done'

export type Todo = {
  id: string
  text: string
  state: TodoState
  ownerSessionId: string | null
  createdBy: WorkstreamActor
  createdAt: string
  updatedAt: string
  /** The workflow step that added this todo; a second add with the same step key returns it. */
  origin?: WorkflowOrigin | null
}

export type ActivityKind =
  | 'worktree-created'
  | 'worker-started'
  | 'worker-done'
  | 'todo-changed'
  | 'pr-opened'
  | 'worktree-removed'
  | 'member-attached'
  | 'member-detached'
  | 'orchestrator-restarted'
  | 'escalated'
  | 'escalation-settled'
  | 'milestone'
  | 'closed'
  | 'reopened'
  | 'decision-requested'
  | 'decision-settled'
  | 'decision-reopened'
  | 'rule-changed'
  | 'liaison-restarted'
  | 'liaison-toggled'
  | PipelineActivityKind

export type LiaisonActivityKind = Extract<
  ActivityKind,
  | 'decision-requested'
  | 'decision-settled'
  | 'decision-reopened'
  | 'rule-changed'
  | 'liaison-restarted'
  | 'liaison-toggled'
>

export type ActivityEntry = {
  at: string
  kind: ActivityKind
  summary: string
  subject: string | null
  /** Set on the wire when `kind` was projected to `milestone` so an older client never meets a kind it cannot draw. */
  liaisonKind?: LiaisonActivityKind
  pipelineKind?: PipelineActivityKind
}

export type OrchestratorState = 'starting' | 'running' | 'restarting' | 'stopped'

export type WorkstreamOrchestrator = {
  agent: string
  model: string | null
  launchOverrides?: AgentLaunchOptionSelection
  agentSessionId: string | null
  providerSessionId: string | null
  state: OrchestratorState
  restarts: string[]
}

export type WorkstreamHome = {
  hostId: string
  workspaceKey: WorkspaceKey
  folderPath: string
  /** The project group the home folder workspace lives in; absent on records written before it was kept. */
  projectGroupId?: string
}

export type WorkstreamSettings = {
  workerCap: number
  defaultWorkerAgent: string | null
  /** Absent on records written before the liaison existed; read as false. */
  liaisonEnabled?: boolean
  /** The user lets the orchestrator start workers in worktrees of the workstream's own repos without asking. Absent reads as false. */
  autoApproveWorkerStarts?: boolean
  /** The user lets the orchestrator mark its draft PR ready for review once its QA passes; merging stays the user's. Absent reads as false. */
  markReadyAfterQa?: boolean
}

export type OneOffStarter =
  | { kind: 'user' }
  | { kind: 'agent'; agentSessionId: string; label: string | null }
  | { kind: 'workflow'; workflowName: string; runId: string; label: string | null }

export type OneOffOutcome = 'finished' | 'stopped' | 'worktree-removed'

export type OneOffRunInfo = {
  /** The single member's key, kept after the member is dropped. */
  workspaceKey: WorkspaceKey
  /** The member's execution host. */
  hostId: string
  /** Branch or folder name at start, for history after deletion. */
  workspaceLabel: string
  /** The trimmed goal text; '' when only an issue was given. */
  goal: string
  startedBy: OneOffStarter
  startedAt: string
  /** Null while active; set in the same commit as `archivedAt`. */
  outcome: OneOffOutcome | null
  /** Captured at archive from the draft-pr gate evidence when present. */
  prUrl: string | null
}

export type Workstream = {
  id: string
  schemaVersion: 1
  name: string
  slug: string
  ownerHostId: string
  createdAt: string
  updatedAt: string
  archivedAt: string | null
  tracker: TrackerRef | null
  branchBase: string
  settings: WorkstreamSettings
  home: WorkstreamHome
  orchestrator: WorkstreamOrchestrator
  runId: string
  members: Member[]
  todos: Todo[]
  activity: ActivityEntry[]
  /** The liaison fields are absent on records written before the liaison existed; the schema fills defaults on read. */
  liaison?: WorkstreamLiaison | null
  decisions?: Decision[]
  rules?: StandingRule[]
  /** Absent on records written before the liaison summary existed; the schema fills defaults on read. */
  liaisonSummaries?: LiaisonSummaryVersion[]
  liaisonSummarySeenVersion?: number
  lastOrchestratorReportAt?: string | null
  anchorRepoId?: string | null
  pipelineHistory?: HistoryState
  pipelineRun?: PipelineRun | null
  /** Absent or null marks an ordinary workstream. */
  oneOff?: OneOffRunInfo | null
  /** The workflow step that made this record; its step key is unique among records. */
  origin?: WorkflowOrigin | null
  /** The base a workflow approved for this repo; it overrides a worker's own base there. */
  workerBase?: WorkstreamWorkerBase | null
  authorship?: Record<string, AuthorRecord[]>
  authorshipTrackedSince?: string | null
}

export type ClosePreviewReview = 'none' | 'open' | 'draft' | 'merged' | 'closed' | 'unknown'

export type ClosePreviewMember = {
  member: Member
  exists: boolean
  dirtyFileCount: number | 'unknown'
  unpushedCommitCount: number | 'unknown'
  review: ClosePreviewReview
  preselectRemove: boolean
}

export type ClosePreview = {
  members: ClosePreviewMember[]
}

/** Questions waiting on the user, split by who asked; see workstream-questions.ts. */
export type WorkstreamQuestionCounts = {
  decisions: number
  liaison: number
  orchestrator: number
  escalations: number
}

export type WorkstreamRollup = {
  needsYou: number
  working: number
  done: number
  /** Absent from servers that predate question indicators. */
  questions?: WorkstreamQuestionCounts
}

export type WorkstreamSummary = {
  id: string
  name: string
  tracker: TrackerRef | null
  archivedAt: string | null
  rollup: WorkstreamRollup
  liveWorkerCount: number
  home: WorkstreamHome
  orchestrator: { agentSessionId: string | null; state: OrchestratorState }
  oneOff?: OneOffRunInfo | null
}

export type WorkstreamDocKind = 'brief' | 'plan' | 'log'

export type WorkstreamListParams = { archived?: boolean; query?: string }
export type WorkstreamListResult = { workstreams: WorkstreamSummary[] }

export type WorkstreamGetParams = { id: string }
export type WorkstreamStalledWorker = {
  dispatchId: string
  paneKey: string | null
  sessionId?: string
  quietMinutes: number
  handle: string | null
}

export type WorkstreamGetResult = {
  workstream: Workstream
  liveWorkerCount: number
  stalledWorkers?: WorkstreamStalledWorker[]
}

export type WorkstreamReadDocParams = { id: string; doc: WorkstreamDocKind }
export type WorkstreamReadDocResult = { text: string }

export type WorkstreamWorkerBase = { repoId: string; baseRef: string }

/** Only host code reaches `origin`, `pinnedDefinition` and `workerBase`; the RPC schema strips them. */
export type WorkstreamCreateParams = {
  name?: string
  tracker?: TrackerRef
  orchestratorAgent: string
  orchestratorModel?: string
  orchestratorLaunchOverrides?: WorkstreamOrchestrator['launchOverrides']
  pipelineId?: string | null
  anchorRepoId?: string | null
  origin?: WorkflowOrigin
  pinnedDefinition?: PipelineDefinition
  workerBase?: WorkstreamWorkerBase
}
export type WorkstreamMutationResult = { workstream: Workstream }

export type WorkstreamUpdateSettingsParams = {
  id: string
  workerCap?: number
  defaultWorkerAgent?: string
  autoApproveWorkerStarts?: boolean
  markReadyAfterQa?: boolean
}

export type WorkstreamMemberParams = { id: string; hostId: string; workspaceKey: WorkspaceKey }

export type WorkstreamTodoAddParams = { id?: string; text: string }
export type WorkstreamTodoUpdateParams = {
  id?: string
  todoId: string
  text?: string
  state?: TodoState
  ownerSessionId?: string | null
}
export type WorkstreamTodoReorderParams = { id?: string; todoIds: string[] }

export type WorkstreamTextParams = { id?: string; text: string }

export type WorkstreamEscalateOption = { id: string; label: string; description?: string }
export type WorkstreamEscalateParams = {
  workstreamId?: string
  workerSessionId: string
  requestId?: string
  question: string
  options: WorkstreamEscalateOption[]
  floor?: DecisionFloor
}
export type WorkstreamEscalateResult = { escalationId: string }

export type WorkstreamEscalationAnswerParams = {
  escalationId: string
  optionId?: string
  text?: string
}

export type WorkstreamAttachFileParams = {
  id?: string
  workerSessionId: string
  path: string
}
export type WorkstreamAttachFileResult = { destinationPath: string }

export type WorkstreamIdParams = { id: string }
export type WorkstreamCloseCommitParams = { id: string; removeWorkspaceKeys: string[] }

export type WorkstreamDecisionRequestParams = {
  id?: string
  question: string
  options: DecisionOption[]
  refs?: Partial<DecisionRefs>
  floor?: DecisionFloor
  workerSessionId?: string
  requestId?: string
}
export type WorkstreamDecisionSettleParams = {
  id?: string
  decisionId: string
  optionId?: string
  text?: string
  precedentId: string
}
export type WorkstreamDecisionPassParams = {
  id?: string
  decisionId: string
  question?: string
  options?: DecisionOption[]
}
export type WorkstreamDecisionAnswerParams = {
  id: string
  decisionId: string
  optionId?: string
  text?: string
}
export type WorkstreamDecisionReopenParams = WorkstreamDecisionAnswerParams
export type WorkstreamDecisionListParams = { id?: string; state?: DecisionState }
export type WorkstreamDecisionResult = { decision: Decision }
export type WorkstreamDecisionListResult = {
  decisions: Decision[]
  rules: StandingRule[]
  /** The avatar's rules that guide this liaison (`rulesGuidingLiaison`); absent from older hosts and where no avatar runs. */
  avatarRules?: LiaisonAvatarRule[]
}
export type WorkstreamReportParams = {
  id?: string
  text: string
  milestone?: boolean
  refs?: Partial<DecisionRefs>
}
export type WorkstreamDirectiveParams = {
  id?: string
  text: string
  refs?: Partial<DecisionRefs>
}
export type WorkstreamRuleAddParams = { id?: string; text: string; fromDecisionId?: string }
export type WorkstreamRuleAddResult = { rule: StandingRule }
export type WorkstreamRuleRemoveParams = { id?: string; ruleId: string }
export type WorkstreamSetLiaisonEnabledParams = { id: string; enabled: boolean }
export type WorkstreamSummarySetParams = {
  id?: string
  whereThingsStand: string
  next: string
  risks?: string
  reason: LiaisonSummaryCallerReason
}
export type WorkstreamSummarySetResult = { workstream: Workstream; stored: boolean }
export type WorkstreamSummaryMarkSeenParams = { id: string; version: number }
