import type { ExecutionSnapshotStateResult, ReviewIdentity } from '@quirky/plugin-sdk'
import type { CheckApplicability, CheckResult } from '@quirky/plugin-sdk/check-results'
import type { HandoffPolicy } from '@quirky/plugin-sdk/handoff'
import type { RefereeRecord } from '@quirky/plugin-sdk/referee'
import type { ArtifactRef, RequirementsRef } from '../contracts/replay-records-v2'
import type { ScopeEvent, ScopeLease } from '../contracts/workstreams-scope-v1'
import type {
  CastSelector,
  ModelFamily,
  PipelineDefinition,
  PipelineStage
} from '../domain/pipeline-schema'

export type StageStatus =
  | 'waiting'
  | 'open'
  | 'in-round'
  | 'checking-gate'
  | 'waiting-on-you'
  | 'passed'
  | 'skipped'

export type GateCheckOutcome =
  | 'verified'
  | 'failed'
  | 'skipped'
  | 'waived'
  | 'unavailable'
  | 'check-error'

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
  attempt: number
  relaunchOf: string | null
  taintedAsAuthor: boolean
  startedAt: string
  endedAt: string | null
  outcome: string
  /** The launch that bound this session; an agent names it when it hands its stage over. */
  launchOperationId?: string
  /** Its attempt record; absent on sessions started before Pipelines kept one. */
  attemptKey?: string
  /** Set on a stage that uses handoffs: its start, and the answers it was started with. */
  handoff?: { id: string; steering: string[] }
  /** Digest of the ID this reviewer was told to report with. */
  reportKey?: string
  /** Its work was handed over and only lacks a review, which uses up no attempt. */
  awaitsReview?: true
}

export type VerdictFinding = {
  findingId: string
  criterion: string | null
  detail: ArtifactRef
}

export type StageVerdict = {
  round: number
  memberKey: string
  status: 'pass' | 'fail'
  bySessionId: string
  relayed: boolean
  reviewedHeadOid: string | null
  findingKeys: string[]
  summary: string
  at: string
  /** Set when Quirky couldn't tell whether the reviewer is a different agent from the author. */
  independenceUnchecked?: boolean
  /** Why a Git workspace's verdict has no reviewed commit. */
  unpinnedReason?: 'dirty' | 'unreadable'
  /** Absent on verdicts recorded before Pipelines kept them. */
  attempt?: number
  findings?: VerdictFinding[]
  /** The handoff whose session recorded it, when that session said so. */
  handoffId?: string
  /** The launch the reviewer named, or why what it named is none. A gate only refuses an author's. */
  reporter?: { sessionId: string } | { unresolved: string }
}

/** Where a member's tests run and who chose them, or why no command could be chosen. */
export type MemberTestCommand =
  | {
      status: 'resolved'
      command: string
      cwd: string | null
      source: 'definition' | 'override' | 'discovered'
      evidence: string | null
    }
  | {
      status: 'missing' | 'ambiguous' | 'unreadable' | 'unavailable'
      reason: string
      candidates: string[]
    }

export type MemberGateCheckResult = {
  memberKey: string
  hostId: string
  check: string
  command: string | null
  /** Folder inside the workspace the command ran in; absent for the workspace root. */
  cwd?: string
  outcome: GateCheckOutcome
  reason: string
  diagnostic: string
  inputFingerprint: string | null
  attempt: number
  round: number
  /** Which reviewer verdict a reviewer gate read; absent on other gates and older records. */
  reviewVerdictDigest?: string
  /** The pull request a review-state check found. */
  review?: ReviewIdentity
  /** Host time spent on its commands, with and without waiting for the host. */
  runnerMs?: number
  elapsedMs?: number
  /** The workspace around the check, read only while the project keeps replay content. */
  observed?: { before: ExecutionSnapshotStateResult; after: ExecutionSnapshotStateResult }
  at: string
  /** What the result was bound to when accepted; absent on older runs, which read as unknown. */
  checkResult?: CheckResult
}

/** What a member held when the stage was handed over. */
export type StageOutputSnapshot = {
  memberKey: string
  hostId: string
  workspaceId: string
  attempt: number
  round: number
  head: string | null
  changes: 'clean' | 'uncommitted' | null
  at: string
}

export type LockedTest = {
  memberKey: string
  hostId: string
  command: string
  testFilePath: string
  commitOid: string
  contentsSha256: string
  contents: string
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
  | 'handoff-paused'
  | 'progress-stalled'
  | 'rechecks-exhausted'

export type StageDecisionRecord = {
  decisionId: string
  correlationId: string
  kind: StageDecisionKind
  state: 'pending' | 'settled' | 'withdrawn'
  by: string | null
  at: string
  round: number | null
  optionId: string | null
  degradedReasons?: string[]
  /** The commit of each Git workspace the card was asked about. */
  inputs?: Record<string, string>
  /** Earlier stages whose changed or broken proof the card named, so approving it answers for them. */
  covers?: string[]
  /** Workspaces the card said had left the workstream while holding required proof. */
  gone?: string[]
  /** Replaces an answer of yours that could not be applied, so only you may answer it. */
  ownerOnly?: boolean
  /** The start the card names, unless it is the stage's own and may be sent again. */
  startAsked?: StartAsked
  /** Workspaces seen at another commit since; never cleared, so restoring one revives nothing. */
  staleMembers?: string[]
  /** The answer was refused because the work had changed; it covers nothing. */
  notApplied?: boolean
  settledAt?: string
  /** What was written with the answer; absent when nothing was, and on older records. */
  reply?: string
  settledBy?: Extract<ScopeEvent, { kind: 'scope.decision.settled' }>['settledBy']
  /** The worker session a monitor card was about; absent on stage-level cards and older records. */
  sessionId?: string
  /** The choices a worker itself offered, when its question was escalated with them. */
  options?: { id: string; label: string; description?: string }[]
  /** How many sessions the stage had when this was answered; absent on older records. */
  sessionsWhenSettled?: number
  /** The start that wasn't confirmed yet when this was answered, so it is about that agent's work. */
  startWhenSettled?: string
}

/** A decision request saved before it is sent, until its card is recorded or refused. */
export type StageDecisionFiling = {
  operationId: string
  title: string
  body: string
  decision: {
    correlationId: string
    kind: StageDecisionKind
    round: number | null
    at: string
    degradedReasons: string[]
    inputs?: Record<string, string>
    covers?: string[]
    gone?: string[]
    ownerOnly?: boolean
    startAsked?: StartAsked
    sessionId?: string
    options?: { id: string; label: string; description?: string }[]
  }
}

/** An unconfirmed start that a card asks the owner about. It can be an earlier stage's. */
export type StartAsked = {
  stageId: string
  launch: string
  /** Its exact copies can't be used any more, so its text goes once the owner is asked. */
  copiesRefused?: true
}

/** Whether a stage's accepted proof still holds, kept beside the evidence and never over it. */
export type StageApplicability = CheckApplicability & {
  at: string
  /** The place in `gateResults` of the result it judged, once a later stage has asked. */
  result?: number
}

/** One repeat of an accepted check, saved before it runs. Its result joins the stage's `gateResults`. */
export type StageRecheck = {
  id: string
  memberKey: string
  hostId: string
  attempt: number
  /** The stage that can't pass without this proof. */
  neededBy: { stageId: string; attempt: number; round: number }
  /** Why the proof it replaces didn't count any more. */
  reasons: string[]
  from: string | null
  to: string
  /** Attempts that started on the workspace since that proof. */
  repairs: string[]
  /** The agent was kept after a failed check, so its repair has no attempt of its own. */
  keptSession?: true
  requirements?: { revision: string; criteria: string[] }
  startedAt: string
  /** `reused` ran nothing: the workspace is back at a commit that was already checked. */
  outcome: 'running' | 'passed' | 'failed' | 'unavailable' | 'discarded' | 'interrupted' | 'reused'
  finishedAt: string | null
  elapsedMs?: number
  runnerMs?: number
  /** Its place in `gateResults`. */
  result?: number
}

/** Proof of an earlier stage that no longer holds, which is why this stage's attempt failed. */
export type BrokenProof = Pick<
  MemberGateCheckResult,
  'memberKey' | 'hostId' | 'check' | 'reason' | 'diagnostic' | 'inputFingerprint' | 'at'
> & {
  attempt: number
  stageId: string
  requirements: string[]
}

export type DeclaredTest = {
  memberKey: string
  command: string
  testFilePath: string
  contents?: string
}

export type CastOverride = {
  selector: CastSelector | { kind: 'relax' }
  decisionId: string
}

/**
 * One stage session's monitor timers, saved on the stage so a worker restart resumes the
 * same clock instead of starting it over. Absent on runs recorded before monitors existed,
 * and created on the first tick that observes the session. Times are epoch milliseconds.
 */
export type StageSessionMonitorState = {
  sessionId: string
  activeWorkingMs: number
  lastTickAt: number
  lastActivityAt: number
  lastFileChangeAt: number
  lastTreeFingerprint: string | null
  observedState: 'working' | 'attention' | 'idle' | 'ended' | null
  seenWorking: boolean
  waitingOnUser: boolean
  waitingObservedAttention: boolean
  waitingStartedAt: number | null
  pendingQuestion: string | null
  pendingOptions: { id: string; label: string }[]
  unansweredQuestionFiled: boolean
  unansweredDecisionId: string | null
  softLimitNotified: boolean
  hardLimitInterruptSucceeded: boolean
  hardLimitDecisionFiled: boolean
  hardLimitDecisionId: string | null
  /** Raised each time the timers reset, so a later hard limit interrupts under a fresh operation. */
  hardLimitEpoch: number
  idleNotified: boolean
  turnEndedIdleNotified: boolean
  noProgressNotified: boolean
  lastTurnId: string | null
  consecutiveFails: { signature: string; count: number } | null
  seenToolCallIds: string[]
  /** The settled decision whose answer already reset these timers, so it is never applied twice. */
  continueResetFor: string | null
  relaunchResetFor: string | null
  /** What the hard-limit interrupt actually did, when it succeeded. */
  hardInterruptEffect: 'turn-cancelled' | 'session-stopped' | null
  /** The settled relaunch decision already acted on (stopped + relaunched), so a crash retry is safe. */
  relaunchActedFor: string | null
  /** The settled unanswered-question decision whose answer was already forwarded to this worker. */
  answerForwardedFor: string | null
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
  castOverrides: CastOverride[]
  allowPromptOnly: boolean
  startingCommitByMember: Record<string, string>
  sessions: StageSessionBinding[]
  /** Per-session monitor timers keyed by session ID; absent until a monitor observes this stage. */
  monitor?: Record<string, StageSessionMonitorState>
  verdicts: StageVerdict[]
  lastFailFindingsSignature: string | null
  gateResults: MemberGateCheckResult[]
  /** Per-member commands chosen for the latest check; absent when the gate names its own. */
  testCommands?: Record<string, MemberTestCommand>
  declaredTest: DeclaredTest | null
  lockedTest: LockedTest | null
  reproTestModifiedByFix: boolean
  outputs: Record<string, string>
  /** One per member and hand-over; absent on runs older than it. */
  outputSnapshots?: StageOutputSnapshot[]
  handoffNote: string | null
  decisions: StageDecisionRecord[]
  filing?: StageDecisionFiling | null
  applicability?: Record<string, StageApplicability>
  passedBy: 'gate' | 'approved' | 'accepted' | null
  skippedBy: 'condition' | 'liaison' | 'user' | null
  skipReason: string | null
  openedAt: string | null
  finishedAt: string | null
  /** The newest start asked for, saved first, so a session it replaces can't report a late result. */
  startingHandoff?: {
    id: string
    /** The saved launch it waits on. That intent alone says what was asked and whether it was answered. */
    launch?: string
    role: StageSessionRole
    relaunchOf: string | null
    attempt: number
    round: number
    steering: string[]
    /** Set for a reviewer, which reports with this ID in place of `id`. */
    reportKey?: string
    /** Read from that launch's receipt with the run, and never saved with it. */
    unanswered?: true
    asks: number
    askedAt: string
    /** Its agent named this launch in a report, so one is at work and no refusal proves otherwise. */
    reported?: true
    /** Sessions that ended while this was unanswered; one of them can be its own. */
    ended?: { sessionId: string; at: string; outcome: string }[]
  }
  /** Starts given up without an answer. */
  abandonedStarts?: number
  /** The last of those, to be asked for once more before another agent starts beside it. */
  givenUpStart?: GivenUpStart
  /** The failed attempt after which the running session was left to go on. */
  keptSession?: { attempts: number; requested: HandoffPolicy; reason: string }
  /** Repeats of this stage's check for later stages, oldest first; absent unless the stage asks for them. */
  rechecks?: StageRecheck[]
  extraRechecks?: number
  /** Earlier proof that failed this stage's attempts. */
  brokenProof?: BrokenProof[]
  /** The newest check, when a person asked for it. The sessions there were then haven't heard its result. */
  unreportedCheck?: { at: string; sessions: number; attempts: number }
  /** Progress advice after each failed attempt, oldest first; absent unless the stage asks for it. */
  referee?: RefereeRecord[]
}

export type GivenUpStart = {
  launch: string
  /** The owner's card said that its agent may have to be closed by hand. */
  ownerTold?: true
  /** How often its exact copies could not be confirmed, so it was not asked for. */
  copyTries?: number
  /** The commit that sets this drops the start, so it is never saved. */
  settled?: true
}

export type OneOffMetadata = {
  defaultAgent?: { agent: string; model?: string; effort?: string }
  workspaceId: string
  hostId: string
  workspaceLabel: string
  goal: string
  startedBy: 'user' | 'agent' | 'plugin'
  outcome: 'finished' | 'stopped' | 'worktree-removed' | null
  prUrl: string | null
  trackerRef: Record<string, unknown> | null
  /** Set on new runs: an agent's hand-over must name the launch that is bound to the stage. */
  launchFence?: true
}

export type PipelineRunRecord = {
  projectKey: string
  runId: string
  scopeId: string
  pipelineId: string
  pipelineName: string
  definitionRevision: number
  definitionDigest: string
  definition: PipelineDefinition
  oneOff: OneOffMetadata | null
  status: 'running' | 'completed' | 'stopped'
  currentStageId: string | null
  revision: number
  scopeEpoch: number
  membershipRevision: number
  lease: ScopeLease | null
  stages: Record<string, StageRunState>
  authorSessionIds: string[]
  authorFamiliesByMember: Record<string, ModelFamily[]>
  /** What every handoff repeats. Kept only when the definition uses handoffs. */
  handoffTask?: { goal: string | null; acceptanceCriteria: string | null }
  /** The approved requirements every check answers for. Kept only when the definition uses rechecks. */
  requirements?: RequirementsRef
  orchestratorUnresponsiveSince: string | null
  rewakeSentAt: string | null
  /** Answers delivered again after they were applied; absent on runs older than the count. */
  duplicateSignals?: number
  startedAt: string
  updatedAt: string
  finishedAt: string | null
  archivedAt: string | null
}

/** Why the stages before the one a run started at were skipped. */
export const STARTED_LATER_SKIP_REASON = 'Started at later stage'

export function createInitialStageState(stage: PipelineStage): StageRunState {
  return {
    stageId: stage.id,
    status: 'waiting',
    round: 0,
    attempts: 0,
    relaunches: 0,
    consecutiveCheckErrors: 0,
    extraRounds: 0,
    extraAttempts: 0,
    extraRelaunches: 0,
    castOverrides: [],
    allowPromptOnly: false,
    startingCommitByMember: {},
    sessions: [],
    verdicts: [],
    lastFailFindingsSignature: null,
    gateResults: [],
    declaredTest: null,
    lockedTest: null,
    reproTestModifiedByFix: false,
    outputs: {},
    handoffNote: null,
    decisions: [],
    passedBy: null,
    skippedBy: null,
    skipReason: null,
    openedAt: null,
    finishedAt: null
  }
}

export function createInitialStagesMap(
  definition: PipelineDefinition
): Record<string, StageRunState> {
  const map: Record<string, StageRunState> = {}
  for (const stage of definition.stages) {
    map[stage.id] = createInitialStageState(stage)
  }
  return map
}
