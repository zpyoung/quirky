import type { PipelineLiaisonSignalKind, StageDecisionMeta } from './workstream-pipeline-types'
import type { FloorReviewDetails } from '../needs-you/needs-you-floor-details'

export const DECISION_BATCH_WINDOW_MS = 180_000
export const DECISION_REQUEST_ID_PREFIX = 'workstream-decision'
export const ESCALATION_REQUEST_ID_PREFIX = 'workstream-escalation'
export const MAX_WORKSTREAM_DECISIONS = 500
export const LIAISON_ENVELOPE_BODY_MAX = 2000

export type LiaisonState = 'starting' | 'running' | 'restarting' | 'stopped'

export type WorkstreamLiaison = {
  agent: string
  model: string | null
  agentSessionId: string | null
  providerSessionId: string | null
  runId: string
  state: LiaisonState
  restarts: string[]
}

export type DecisionState = 'awaiting-liaison' | 'waiting-on-you' | 'settled'
export type DecisionFloor = 'scope-change' | 'irreversible' | 'required-stage'
export type DecisionSettler = 'user' | 'liaison'
export type DecisionSourceKind = 'orchestrator' | 'worker-escalation' | 'pipeline'
export type StandingRuleAuthor = 'user' | 'liaison'

export type DecisionOption = { id: string; label: string; description?: string }

export type DecisionRefs = { todoIds: string[]; workerSessionIds: string[] }

export type DecisionSettlement = {
  by: DecisionSettler
  optionId: string | null
  text: string | null
  precedentId: string | null
  reopened: boolean
  at: string
  withdrawn?: boolean
}

export type Decision = {
  /** 'dec_' + ulid */
  id: string
  /** 1-based per workstream and never reused */
  number: number
  question: string
  options: DecisionOption[]
  presented: { question: string; options: DecisionOption[] } | null
  refs: DecisionRefs
  floor: DecisionFloor | null
  floorDetails?: FloorReviewDetails
  source: {
    kind: DecisionSourceKind
    workerSessionId: string | null
    requestId: string | null
  }
  state: DecisionState
  askId: string | null
  batchId: string | null
  sentAt: string | null
  settlement: DecisionSettlement | null
  history: DecisionSettlement[]
  retired: boolean
  createdAt: string
  updatedAt: string
  stage?: StageDecisionMeta | null
}

export type StandingRule = {
  /** 'rule_' + ulid */
  id: string
  text: string
  createdBy: StandingRuleAuthor
  fromDecisionId: string | null
  createdAt: string
  removedAt: string | null
}

export type LiaisonEnvelope = {
  kind: string
  threadId: string | null
  refs: { todoIds: string[]; workerSessionIds: string[]; decisionIds: string[] }
  body: string
}

export type LiaisonSignalKind =
  | 'decision-requested'
  | 'decision-answered'
  | 'decision-corrected'
  | 'liaison-directive'
  | 'orchestrator-report'
  | 'user-messaged-orchestrator'
  | 'rule-changed'
  | 'liaison-changed'
  | PipelineLiaisonSignalKind

export type LiaisonSignal = {
  kind: LiaisonSignalKind
  subject: string
  summary: string
  by?: 'user' | 'liaison' | 'worker'
  answer?: { optionId?: string; text?: string }
  envelope?: LiaisonEnvelope
}
