import type { StageCast } from './workstream-pipeline-types'

export const STAGE_KIND_VALUES = ['standard', 'task-graph', 'review'] as const
export type StageKind = (typeof STAGE_KIND_VALUES)[number]

export const SEVERITY_VALUES = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const
export type Severity = (typeof SEVERITY_VALUES)[number]

export const CI_PROVIDER_VALUES = ['github', 'gitlab'] as const
export type CiProvider = (typeof CI_PROVIDER_VALUES)[number]

export const GATE_CACHE_STATUS_VALUES = ['passed', 'failed'] as const
export type GateCacheStatus = (typeof GATE_CACHE_STATUS_VALUES)[number]

export const GATE_VIA_VALUES = ['local', 'ci'] as const
export type GateVia = (typeof GATE_VIA_VALUES)[number]

export const TASK_STATUS_VALUES = [
  'pending',
  'running',
  'accepted',
  'merged',
  'superseded',
  'stopped',
  'dropped'
] as const
export type TaskStatus = (typeof TASK_STATUS_VALUES)[number]

export const REWORK_RULING_VALUES = ['merge-as-is', 'supersede'] as const
export type ReworkRuling = (typeof REWORK_RULING_VALUES)[number]

export const REWORK_RULING_BY_VALUES = ['quirky', 'orchestrator'] as const
export type ReworkRulingBy = (typeof REWORK_RULING_BY_VALUES)[number]

export const TASK_DEGRADED_VALUES = ['folder', 'remote-serial'] as const
export type TaskDegraded = (typeof TASK_DEGRADED_VALUES)[number]

export const GATE_RECORD_KIND_VALUES = ['merge', 'fix-batch', 'final', 'entry'] as const
export type GateRecordKind = (typeof GATE_RECORD_KIND_VALUES)[number]

export const GATE_RECORD_RESULT_VALUES = ['running', 'passed', 'failed', 'check-error'] as const
export type GateRecordResult = (typeof GATE_RECORD_RESULT_VALUES)[number]

export const CHECKPOINT_STATUS_VALUES = [
  'open',
  'reviewing',
  'fixing',
  'closed',
  'blocked'
] as const
export type CheckpointStatus = (typeof CHECKPOINT_STATUS_VALUES)[number]

export const TASK_GRAPH_APPROVAL_VALUES = ['not-required', 'pending', 'approved'] as const
export type TaskGraphApproval = (typeof TASK_GRAPH_APPROVAL_VALUES)[number]

export const FINDING_CONFIDENCE_VALUES = ['HIGH', 'MEDIUM', 'LOW'] as const
export type FindingConfidence = (typeof FINDING_CONFIDENCE_VALUES)[number]

export const LENS_REPORT_STATUS_VALUES = ['reported', 'not-reviewable'] as const
export type LensReportStatus = (typeof LENS_REPORT_STATUS_VALUES)[number]

export const LENS_ROUND_MODE_VALUES = ['full', 'closure'] as const
export type LensRoundMode = (typeof LENS_ROUND_MODE_VALUES)[number]

export const LENS_ROUND_LENS_STATUS_VALUES = ['running', 'reported', 'blocked'] as const
export type LensRoundLensStatus = (typeof LENS_ROUND_LENS_STATUS_VALUES)[number]

export const RULING_DECISION_VALUES = ['accept', 'reject'] as const
export type RulingDecision = (typeof RULING_DECISION_VALUES)[number]

export const LEDGER_ORIGIN_VALUES = ['checkpoint', 'review'] as const
export type LedgerOrigin = (typeof LEDGER_ORIGIN_VALUES)[number]

export type LensSpec = {
  id: string
  name: string
  skill: string | null
  prompt: string | null
  cast: StageCast | null
  idPrefix: string
}

export type CiGateSpec = {
  provider: CiProvider
  workflow: string
  inputs: Record<string, string>
}

export type GateCommandSpec = {
  command: string | null
  ci: CiGateSpec | null
  timeoutSeconds: number
}

export type TaskGraphStageConfig = {
  width: number
  requireGraphApproval: boolean
  implementerCast: StageCast | null
  gate: {
    build: string | null
    targetedTest: string | null
    testGlob: string | null
    fullSuite: GateCommandSpec
    mergeGateCi: CiGateSpec | null
    timeoutSeconds: number
  }
  checkpoints: { enabled: boolean; maxOpen: number; lenses: LensSpec[] }
}

export type ReviewStageConfig = {
  lenses: LensSpec[]
  threshold: Severity
  roundCap: number
  closureRounds: boolean
  entryGate: GateCommandSpec
  fixers: { cast: StageCast | null; width: number }
}

export type GateCacheEntry = {
  status: GateCacheStatus
  exitCode: number | null
  ranAt: string
  via: GateVia
  ciRunUrl: string | null
  outputTail: string | null
}

export type TaskSpec = {
  id: string
  title: string
  contract: string
  acceptance: string[]
  scopeFiles: string[]
  memberKey: string
  dependsOn: string[]
  orderAfter: string[]
}

export type TaskReworkRulingRecord = {
  checkpointId: string
  ruling: ReworkRuling
  reason: string
  by: ReworkRulingBy
}

export type TaskRunRecord = {
  status: TaskStatus
  attempt: number
  base: string | null
  headAtDispatch: string | null
  worktreePath: string | null
  branch: string | null
  sessionId: string | null
  treeHash: string | null
  commit: string | null
  mergeCommit: string | null
  heldBy: string[]
  stopReason: string | null
  reworkRulings: TaskReworkRulingRecord[]
  waitingForSlotSince: string | null
  degraded: TaskDegraded | null
}

export type GateRecord = {
  id: string
  kind: GateRecordKind
  memberKey: string
  base: string
  head: string
  commands: string[]
  result: GateRecordResult
  via: GateVia
  ciRunUrl: string | null
  failedCommand: string | null
  outputTail: string | null
  at: string
}

export type Finding = {
  id: string
  lensId: string
  title: string
  detail: string
  severity: Severity
  confidence: FindingConfidence
  category: string
  location: string | null
  evidence: string[]
}

export type LensReport = {
  lensId: string
  sessionId: string
  status: LensReportStatus
  findings: Finding[]
  suppressedCount: number
  contestedCount: number
  advisoryCount: number
}

export type FixPacketSpec = {
  id: string
  findingIds: string[]
  scopeFiles: string[]
  acceptance: string[]
  brief: string
  memberKey: string
}

export type FixPacketRecord = FixPacketSpec & { record: TaskRunRecord }

export type LensRoundLensState = {
  sessionId: string | null
  status: LensRoundLensStatus
  relaunches: number
  report: LensReport | null
}

/** A further member a lens round reviews beside its primary one, with that member's own range. */
export type LensRoundExtraMember = {
  memberKey: string
  memberPath: string
  rangeBase: string
  rangeHead: string
}

/** Launch inputs a lens relaunch needs that the rest of the round record does not hold. */
export type LensRoundLaunch = {
  criteria: string
  depth: 'standard' | 'deep'
  memberKey: string
  memberPath: string
  extraMembers?: LensRoundExtraMember[]
}

export type LensRoundRecord = {
  round: number
  mode: LensRoundMode
  rangeBase: string
  rangeHead: string
  lenses: Record<string, LensRoundLensState>
  rulingsComplete: boolean
  fixPackets: FixPacketRecord[]
  launch?: LensRoundLaunch | null
}

export type CheckpointRecord = {
  id: string
  base: string
  head: string
  covers: string[]
  holds: string[]
  status: CheckpointStatus
  round: LensRoundRecord | null
}

export type TaskGraphAmendment = { at: string; by: string; summary: string }

export type TaskGraphRunState = {
  tasks: TaskSpec[]
  revision: number
  amendments: TaskGraphAmendment[]
  records: Record<string, TaskRunRecord>
  greenByMember: Record<string, string>
  integrationHeadByMember: Record<string, string>
  gates: GateRecord[]
  checkpoints: CheckpointRecord[]
  approval: TaskGraphApproval
  mainTreePaused: boolean
}

export type Ruling = {
  findingId: string
  decision: RulingDecision
  effectiveSeverity: Severity | null
  reason: string
  by: string
  at: string
}

export type LedgerEntry = {
  finding: Finding
  ruling: Ruling | null
  stageId: string
  origin: LedgerOrigin
  firstRound: number
  lastSeenRound: number
  seenInRounds: number[]
  vetoedAt: string | null
}

export type ReviewRunState = {
  entryGate: GateRecord | null
  rounds: LensRoundRecord[]
  gates: GateRecord[]
  greenByMember: Record<string, string>
  integrationHeadByMember: Record<string, string>
  stageStartByMember: Record<string, string>
}
