import type { WorkspaceKey } from '../folder-workspace-types'
import type { IssueKind } from '../issues/issue-types'
import type { TuiAgent } from '../tui-agent'
import type { Decision } from './workstream-decision-types'
import type {
  GateCacheEntry,
  ReviewRunState,
  ReviewStageConfig,
  StageKind,
  TaskGraphRunState,
  TaskGraphStageConfig
} from './pipeline-stage-kinds-types'
import type { Workstream } from './workstream-types'

export type {
  CheckpointRecord,
  CiGateSpec,
  Finding,
  FixPacketRecord,
  FixPacketSpec,
  GateCacheEntry,
  GateCommandSpec,
  GateRecord,
  LedgerEntry,
  LensReport,
  LensRoundRecord,
  LensSpec,
  ReviewRunState,
  ReviewStageConfig,
  Ruling,
  Severity,
  StageKind,
  TaskGraphRunState,
  TaskGraphStageConfig,
  TaskRunRecord,
  TaskSpec,
  TaskStatus
} from './pipeline-stage-kinds-types'

export type ModelFamily =
  | 'claude'
  | 'openai'
  | 'gemini'
  | 'grok'
  | 'deepseek'
  | 'qwen'
  | 'mistral'
  | 'kimi'
  | 'unknown'

export type TierCandidate = {
  agent: TuiAgent
  model?: string
  effort?: string
}

export type CastRule = 'different-family' | 'cheap-tier' | 'strong-tier' | 'any'

export type CastSelector =
  | { kind: 'agent'; agent: TuiAgent; model?: string; effort?: string }
  | { kind: 'rule'; rule: CastRule }

export type StageCast = {
  primary: CastSelector
  fallbacks: CastSelector[]
}

export type EvidenceGateCheck =
  | 'test-fails-now'
  | 'fails-at-base-passes-now'
  | 'tests-pass'
  | 'draft-pr-open'
  | 'shell'

export type StageGate =
  | {
      kind: 'evidence'
      check: EvidenceGateCheck
      command?: string
      timeoutSeconds: number
      attempts: number
      failedTestPattern?: string
    }
  | { kind: 'approval' }
  | { kind: 'reviewer' }
  | { kind: 'orchestrator' }

export type RoundSide = {
  cast: StageCast | null
  skill: string | null
  prompt: string | null
}

export type StageRounds = {
  mode: 'check-then-fix' | 'single-agent'
  max: number
  stopOnNoProgress: boolean
  check?: RoundSide
  fix?: RoundSide & { continueSession?: boolean }
  agent?: RoundSide
}

export type StageSkipCondition =
  | { kind: 'diff-lines-lt'; lines: number }
  | { kind: 'changed-files-match'; glob: string }
  | { kind: 'workspace-kind'; value: 'folder' }
  | { kind: 'shell'; command: string }

export type StageLimits = {
  softMinutes: number
  hardMinutes: number
  idleMinutes: number
  noProgressMinutes: number
  relaunches: number
}

export type StageInputRef = { stageId: string; output: string }
export type StageOutputSpec = { key: string; path: string }

export type PipelineStage = {
  id: string
  name: string
  skill: string | null
  prompt: string | null
  interactive: boolean
  cast: StageCast | null
  continueSession: boolean
  gate: StageGate
  rounds: StageRounds | null
  inputs: StageInputRef[]
  outputs: StageOutputSpec[]
  handoffTemplate: string | null
  handoffApproval: boolean
  skipConditions: StageSkipCondition[]
  required: boolean
  limits: StageLimits
  kind?: StageKind
  taskGraph?: TaskGraphStageConfig | null
  review?: ReviewStageConfig | null
}

export type PipelineDefinition = {
  id: string
  name: string
  description: string
  defaultFor: IssueKind[]
  stages: PipelineStage[]
}

export type PipelineRunStatus = 'running' | 'completed' | 'stopped'

export type StageStatus =
  | 'waiting'
  | 'open'
  | 'in-round'
  | 'checking-gate'
  | 'waiting-on-you'
  | 'passed'
  | 'skipped'

export type StageSessionRole = 'work' | 'check' | 'fix'

export type StageSessionBinding = {
  sessionId: string
  role: StageSessionRole
  memberKey: string | null
  hostId: string
  surface: 'chat' | 'terminal'
  agent: string
  model: string | null
  family: ModelFamily | null
  castReason: string
  round: number | null
  relaunchOf: string | null
  taintedAsAuthor: boolean
  startedAt: string
  endedAt: string | null
}

export type StageRoundRecord = {
  round: number
  startedAt: string
  treeFingerprintByMember: Record<string, string>
  findingsSignature: string | null
  sessionIds: string[]
}

export type StageVerdict = {
  bySessionId: string
  relayedBy: 'orchestrator' | null
  memberKey: string
  round: number
  status: 'pass' | 'fail'
  summary: string
  findingKeys: string[]
  headByMember: Record<string, string>
  at: string
}

export type GateRunIntent = {
  startedAt: string
  priorStatus: StageStatus
  tempWorktrees: { memberKey: string; path: string }[]
  overlay: { memberKey: string; path: string } | null
}

export type LockedTest = {
  memberKey: string
  hostId: string
  command: string
  testFilePath: string
  commitOid: string
  contentsSha256: string
}

export type CastOverride = {
  selector: CastSelector | { kind: 'relax' }
  decisionId: string
}

export type StagePassedBy = 'gate' | 'approved' | 'accepted'
export type StageSkippedBy = 'condition' | 'liaison' | 'user'

export type MemberGateCheckStatus =
  | 'passed'
  | 'failed'
  | 'check-error'
  | 'commit-first'
  | 'member-busy'
  | 'not-applicable'

export type MemberGateCheckReason =
  | 'member-changed'
  | 'interrupted-by-restart'
  | 'peer-unreachable'
  | 'test-too-large'
  | 'locked-test-corrupt'
  | 'folder-workspace'
  | 'remote-host-unsupported'

export type MemberGateCheckResult = {
  memberKey: string
  hostId: string
  status: MemberGateCheckStatus
  reason?: MemberGateCheckReason
  summary: string
  outputTail: string | null
  reproTestModifiedByFix?: boolean
  lockedContents?: { utf8: string; sha256: string }
  newCheckWrittenPaths?: { path: string; sha256: string }[]
}

export type PeerGateCheckSpec = {
  check: EvidenceGateCheck
  command?: string
  testFilePath?: string
  timeoutSeconds: number
  failedTestPattern?: string
  startingCommit?: string
  branch?: string
  locked?: { contentsUtf8: string; contentsSha256: string }
  checkWrittenPaths: { path: string; sha256: string }[]
}

export type StageRunState = {
  stageId: string
  status: StageStatus
  round: number
  attempts: number
  relaunches: number
  consecutiveCheckErrors: number
  extraRounds: number
  extraAttempts: number
  extraRelaunches: number
  castOverrides: Partial<Record<StageSessionRole, CastOverride>>
  allowPromptOnly: boolean
  startingCommitByMember: Record<string, string>
  sessions: StageSessionBinding[]
  rounds: StageRoundRecord[]
  verdicts: StageVerdict[]
  gateResults: MemberGateCheckResult[]
  gateRun: GateRunIntent | null
  checkWrittenPaths: Record<string, { path: string; sha256: string }[]>
  declaredTest: { memberKey: string; command: string; testFilePath: string } | null
  lockedTest: LockedTest | null
  reproTestModifiedByFix: boolean
  outputs: Record<string, string>
  handoffNote: string | null
  passedBy: StagePassedBy | null
  skippedBy: StageSkippedBy | null
  skipReason: string | null
  openedAt: string | null
  finishedAt: string | null
  taskGraph?: TaskGraphRunState | null
  review?: ReviewRunState | null
}

export type PipelineRun = {
  id: string
  pipelineId: string
  definition: PipelineDefinition
  status: PipelineRunStatus
  currentStageId: string | null
  stages: Record<string, StageRunState>
  orchestratorUnresponsiveSince: string | null
  rewakeSentAt: string | null
  appliedAt: string
  updatedAt: string
  gateCache?: Record<string, GateCacheEntry>
}

export type StageDecisionKind =
  | 'stage-approval'
  | 'handoff-approval'
  | 'round-cap'
  | 'attempts-exhausted'
  | 'check-errors'
  | 'relaunches-exhausted'
  | 'stage-skip'
  | 'cast-fallback'
  | 'missing-skill'
  | 'stuck-hard-limit'
  | 'unanswered-question'
  | 'graph-approval'
  | 'stage-stalled'

export type StageDecisionDegradedReason = 'folder' | 'remote-host-unsupported' | 'remote-check'

export type StageDecisionMeta = {
  kind: StageDecisionKind
  pipelineRunId: string
  stageId: string
  round: number | null
  sessionId: string | null
  skill: string | null
  degradedFrom: StageDecisionDegradedReason[]
  memberKeys: string[]
}

export type AuthorRecord = {
  sessionId: string
  agent: string
  model: string | null
  family: ModelFamily | null
  attributed: boolean
  recordedAt: string
}

export type PipelineValidationTab =
  | 'instructions'
  | 'gate'
  | 'rounds'
  | 'io'
  | 'handoff'
  | 'skip'
  | 'limits'
  | 'meta'
  | 'tasks'
  | 'checkpoints'
  | 'lenses'
  | 'exit'

export type PipelineValidationIssue = {
  stageId?: string
  tab?: PipelineValidationTab
  field?: string
  code: string
  message: string
}

export type PipelineLibraryEntry = {
  id: string
  filePath: string
  rawYaml: string
  valid: boolean
  definition: PipelineDefinition | null
  issues: PipelineValidationIssue[]
  updatedAt: string
}

export type StageView = {
  pipelineId: string
  pipelineName: string
  stage: PipelineStage
  state: StageRunState
  previousHandoff: string | null
  resolvedInputs: Record<string, string | null>
}

export type StageLaunchResult =
  | { ok: true; workstream: Workstream; binding: StageSessionBinding }
  | {
      ok: false
      reason: 'missing-skill' | 'no-agent-fits'
      workstream: Workstream
      decision: Decision
    }

export type StageAdvanceResult =
  | {
      outcome: 'passed'
      workstream: Workstream
      gateResults?: MemberGateCheckResult[]
    }
  | {
      outcome: 'needs-decision'
      workstream: Workstream
      decision: Decision
      gateResults?: MemberGateCheckResult[]
    }
  | {
      outcome: 'missing-outputs'
      workstream: Workstream
      missingOutputs: { key: string; path: string }[]
    }
  | {
      outcome: 'gate-failed'
      workstream: Workstream
      gateResults: MemberGateCheckResult[]
      decision?: Decision
    }

export type PeerMemberState = {
  head: string
  treeFingerprint: string
  diffLines: number | null
}

export type PipelineActivityKind =
  | 'pipeline-applied'
  | 'pipeline-switched'
  | 'stage-opened'
  | 'stage-passed'
  | 'stage-skipped'
  | 'stage-gate-failed'
  | 'stage-verdict-refused'
  | 'stage-stuck'
  | 'pipeline-completed'
  | 'stage-task-merged'
  | 'stage-task-stopped'
  | 'stage-checkpoint-closed'
  | 'stage-review-round-closed'

export type PipelineLiaisonSignalKind =
  | 'pipeline-applied'
  | 'pipeline-switched'
  | 'pipeline-complete'
  | 'pipeline-stopped'
  | 'stage-passed'
  | 'stage-skipped'
  | 'stage-orchestrator-unresponsive'

export type PipelineSignalKind =
  | 'pipeline-applied'
  | 'pipeline-switched'
  | 'pipeline-complete'
  | 'pipeline-stopped'
  | 'stage-opened'
  | 'stage-skipped'
  | 'stage-passed'
  | 'stage-session-launched'
  | 'stage-session-launch-failed'
  | 'stage-round-finished'
  | 'stage-rounds-ended'
  | 'stage-gate-passed'
  | 'stage-gate-failed'
  | 'stage-decision-settled'
  | 'stage-decision-reopened'
  | 'stage-session-idle'
  | 'stage-session-no-progress'
  | 'stage-session-over-budget'
  | 'stage-session-ended-early'
  | 'stage-question-unanswered'
  | 'stage-orchestrator-unresponsive'
  | 'stage-rewake'
  | 'stage-graph-accepted'
  | 'stage-graph-rejected'
  | 'stage-task-returned'
  | 'stage-task-stopped'
  | 'stage-task-superseded'
  | 'stage-merge-gate'
  | 'stage-checkpoint-opened'
  | 'stage-checkpoint-closed'
  | 'stage-lens-reported'
  | 'stage-lens-blocked'
  | 'stage-round-ready-for-rulings'
  | 'stage-finding-recurring'
  | 'stage-fix-packet-merged'
  | 'stage-slot-wait'
  | 'stage-main-tree-paused'

export type PipelineStarterKind = 'feature' | 'bug-fix' | 'blank'

export type PipelineListParams = Record<string, never>
export type PipelineListResult = { pipelines: PipelineLibraryEntry[] }
export type PipelineStageSkillsResult = { skills: string[] }

export type PipelineGetParams = { id: string }
export type PipelineGetResult = { pipeline: PipelineLibraryEntry }

export type PipelineSaveYamlParams = { id: string; rawYaml: string }
export type PipelineSaveYamlResult = { pipeline: PipelineLibraryEntry }

export type PipelineSaveDefinitionParams = { id: string; definition: PipelineDefinition }
export type PipelineSaveDefinitionResult = { pipeline: PipelineLibraryEntry }

export type PipelineCreateParams = { id: string; name: string; starter: PipelineStarterKind }
export type PipelineCreateResult = { pipeline: PipelineLibraryEntry }

export type WorkstreamPipelineApplyParams = {
  id: string
  pipelineId: string
  startStageId?: string
}

export type WorkstreamPipelineSwitchParams = {
  id: string
  pipelineId: string
  startStageId: string
}

export type WorkstreamStageShowParams = { id?: string; stageId?: string }
export type WorkstreamStageShowResult = { stage: StageView }

export type WorkstreamStageLaunchParams = {
  id?: string
  stageId?: string
  role: StageSessionRole
  memberWorkspaceKey?: WorkspaceKey
  memberHostId?: string
  brief: string
  relaunch?: boolean
}

export type WorkstreamStageAdvanceParams = { id?: string; stageId?: string }

export type WorkstreamStageSkipRequestParams = { id?: string; stageId?: string; reason: string }
export type WorkstreamStageSkipRequestResult = { workstream: Workstream; decision?: Decision }

export type WorkstreamStageVerdictParams = {
  id?: string
  stageId?: string
  verdict: 'pass' | 'fail'
  summary: string
  findingKeys: string[]
  relayedFrom?: string
}

export type WorkstreamStageHandoffParams = {
  id?: string
  stageId?: string
  note: string
  outputs?: Record<string, string>
  testCommand?: string
  testFile?: string
}

export type PeerRunGateCheckParams = {
  workspaceKey: string
  check: PeerGateCheckSpec
}

export type PeerReadMemberStateParams = {
  workspaceKey: string
  base?: string
}
