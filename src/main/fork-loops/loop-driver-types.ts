import type {
  CheckOutcome,
  DiffStats,
  EvaluatorVerdict,
  LoopConfig,
  TreeSnapshot,
  UsageTotals
} from '../../shared/fork-loops/loop-types'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-types'
import type { RaceBinding } from '../../shared/fork-loops/loop-race'
import type {
  HandoffChoice,
  HandoffEffect,
  HandoffResourceFound,
  HandoffResourceRef
} from '../../packages/plugin-sdk/handoff'
import type { ProgressFinding } from '../../packages/plugin-sdk/progress-matcher'
import type { RefereeProvider } from '../../packages/plugin-sdk/referee'
import type { PtyLivenessVerdict } from '../../shared/pty-liveness-verdict'
import type { AgentLaunchPreferences } from '../../shared/agent-session-host-authority'
import type {
  RuntimeTerminalCreate,
  RuntimeTerminalResolvePane,
  RuntimeTerminalWait
} from '../../shared/runtime-terminal-contracts'
import type { TuiAgent } from '../../shared/tui-agent'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { TerminalInputStatusRow } from '../runtime/runtime-hook-agent-row-selection'
import type { AgentRelaunchRuntime } from './agent-session-relaunch'
import type { InputAttribution } from './input-attribution'
import type { IterationObserver } from './iteration-observer'
import type { LoopAgentChangeStore } from './loop-agent-change-store'
import type { LoopAgentServices } from './loop-agent-services'
import type { AttemptOrigin } from './loop-attempt-input'
import type { LoopAttemptRecorder } from './loop-attempt-recording'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { LoopCallMeter, LoopCallRound } from './loop-call-meter'
import type { LoopCheckTarget } from './loop-check'
import type { LoopCheckpointRecording } from './loop-checkpoint-recorder'
import type { StoredLoop } from './loop-database'
import type { LoopEvaluationArgs } from './loop-evaluator'
import type { LoopFlowQueries } from './loop-flow-queries'
import type { LoopHandoffRecords } from './loop-handoff-records'
import type { LoopWorkspaceTarget } from './loop-notes-file'
import type { LoopNestedWork } from './loop-nested-work'
import type { LoopNotifyEvent } from './loop-notify'
import type { LoopDecisionProposal } from './loop-owner-decisions'
import type { LoopRaceTurns } from './loop-race-turn'
import type { LoopRefereeRecords } from './loop-referee-records'
import type { LoopRubricAssessor } from './loop-rubric-assessor'
import type { LoopStore } from './loop-store'
import type { LoopSessionTotals } from './loop-usage'

export type LoopAgentStatusRow = TerminalInputStatusRow &
  Partial<
    Pick<
      AgentStatusIpcPayload,
      'prompt' | 'receivedAt' | 'providerSessionOnly' | 'restoredUnconfirmed'
    >
  >

export type LoopTargets = {
  workspace: LoopWorkspaceTarget
  check: LoopCheckTarget
  executionHostId: string
}

/** The runtime surface a driver uses; every member is optional so partial doubles stay valid. */
export type LoopDriverRuntime = AgentRelaunchRuntime & {
  createTerminal?(
    worktreeSelector: string,
    opts: {
      startupAgent: TuiAgent
      title?: string
      agentArgs?: string | null
      launchPreferences?: AgentLaunchPreferences
      /** Laid over the environment that the launch itself plans. */
      accountEnv?: Record<string, string>
    }
  ): Promise<RuntimeTerminalCreate>
  sendTerminalAgentPrompt?(
    handle: string,
    prompt: string,
    options: {
      inputKind: 'driving'
      acceptQueued?: boolean
      requestId?: string
      observationTimeoutMs?: number
      beforeWrite?: (ptyId: string) => void | Promise<void>
      afterWrite?: (ptyId: string) => void | Promise<void>
    }
  ): Promise<unknown>
  sendTerminal?(
    handle: string,
    action: { interrupt: true },
    options: {
      inputKind: 'driving'
      beforeWrite?: (ptyId: string) => void | Promise<void>
      afterWrite?: (ptyId: string) => void | Promise<void>
    }
  ): Promise<unknown>
  waitForTerminal?(
    handle: string,
    options?: {
      condition?: 'exit' | 'tui-idle'
      timeoutMs?: number
      signal?: AbortSignal
      launchReadiness?: boolean
    }
  ): Promise<RuntimeTerminalWait>
  waitForFreshWorkerComposer?: QuirkyRuntimeService['waitForFreshWorkerComposer']
  readLaunchedAgentForeground?: QuirkyRuntimeService['readLaunchedAgentForeground']
  getTerminalHandleForPaneKey?(paneKey: string): string | null
  getTerminalPtyIdForHandle?(handle: string): string | null
  resolveTerminalPane?(paneKey: string): RuntimeTerminalResolvePane
  getPtyLivenessVerdict?(ptyId: string): PtyLivenessVerdict | null
  readTerminal?(handle: string, options?: { limit?: number }): Promise<{ tail: string[] }>
  getAgentStatusRowsForPane?(paneKey: string): readonly LoopAgentStatusRow[]
  releaseDismissedClaudeDialog?(
    ptyId: string,
    row: Pick<AgentStatusIpcPayload, 'agentType' | 'receivedAt'>
  ): boolean
}

/**
 * Evidence gatherers; each reports failure as data so the driver's decision stays total. A null
 * diff means the change could not be measured.
 */
export type LoopEvidenceTools = {
  snapshotTree(target: LoopWorkspaceTarget): Promise<TreeSnapshot | null>
  diffTrees(
    before: TreeSnapshot,
    after: TreeSnapshot,
    target: LoopWorkspaceTarget
  ): Promise<DiffStats | null>
  runCheck(config: LoopConfig, target: LoopCheckTarget, signal?: AbortSignal): Promise<CheckOutcome>
  evaluate(args: LoopEvaluationArgs): Promise<EvaluatorVerdict>
  /** Absent when this host can't judge a rubric, which leaves its signal unknown. */
  assessRubric?: LoopRubricAssessor['assess']
  /** Absent when this host can't compare versions, which leaves the metric to decide alone. */
  compareVersions?: LoopRubricAssessor['compare']
  readUsage(paneKey: string, worktreeId: string, agent: TuiAgent): Promise<UsageTotals | null>
  /** The provider session a pane runs, known as soon as it starts; null when it isn't. */
  readSession?(paneKey: string, worktreeId: string, agent: TuiAgent): string | null
  /** What one session has used in all, also after its pane is gone. */
  readSessionUsage?(
    sessionId: string,
    worktreeId: string,
    agent: TuiAgent
  ): Promise<Pick<LoopSessionTotals, 'costUsd' | 'wholeSession'> | null>
  readUsageLimit(agent: TuiAgent): { provider: 'claude' | 'codex'; resetsAt: number | null } | null
}

/** Where a race worker's session ran. */
export type LoopRaceWorkerSession = Pick<RaceBinding, 'agent' | 'worktreeId'> & {
  /** Its process was seen to end, so its total can't rise any more. */
  isOver: boolean
}

/** Where a replacement's inputs come from. Without a source, its answers count as unknown. */
export type LoopHandoffSources = {
  records: LoopHandoffRecords
  /** Asks the provider again whether this worker may have a frozen input, and for its content. */
  readResource?(
    ref: HandoffResourceRef,
    worker: { loopId: string; worktreeId: string; agent: TuiAgent }
  ): Promise<HandoffResourceFound | null>
  unresolvedEffects?(loopId: string): HandoffEffect[]
  /** Advice for an adaptive handoff; the loop's own rule decides without it. */
  advice?(loopId: string): HandoffChoice | null
}

/** Advice about a loop's progress. Without it, `config.referee` has no effect. */
export type LoopRefereeSources = {
  records: LoopRefereeRecords
  /** Asked in place of the shared rules. Quirky ships none: no host contract offers a bounded model call. */
  provider?: RefereeProvider
}

export type LoopDriverDeps = {
  store: LoopStore
  runtime: LoopDriverRuntime
  observer: Pick<IterationObserver, 'observeIteration'>
  inputAttribution: Pick<InputAttribution, 'noteLoopWrite' | 'userIdleFor'> &
    Partial<Pick<InputAttribution, 'userInputSince'>>
  tools: LoopEvidenceTools
  checkpoints?: LoopCheckpointRecording
  /** Asks the loop's owner about a change and pauses the loop. Without it the loop only pauses. */
  propose?(loopId: string, proposal: LoopDecisionProposal): void
  /** Adaptive loops: pays for all work. Without it a loop only has its caps. */
  ledger?: LoopBudgetLedger
  /**
   * Opt-in trajectory-derived matcher findings for this loop window, derived by the host under
   * the loop's own matcher scope. Without it referee signals come only from recorded attempts.
   */
  trajectoryFindings?(input: {
    loopId: string
    objectiveRevision: string
    queueItemId: string | null
  }): Promise<readonly ProgressFinding[] | null> | readonly ProgressFinding[] | null
  /** Adaptive loops with a ledger: files what each attempt achieved. */
  attempts?: LoopAttemptRecorder
  /** Loops with an agent plan: who works now, and who has worked. */
  agents?: LoopAgentChangeStore
  /** Acts on agent plans. Without it no loop may have one. */
  agentServices?: LoopAgentServices
  /** Adaptive loops: pays for the calls of a measuring round. */
  meterFor?(round: LoopCallRound): LoopCallMeter
  /** Adaptive loops: the agents that the loop's own agents start elsewhere. */
  nestedWork?: Pick<
    LoopNestedWork,
    'start' | 'refresh' | 'mustWaitFor' | 'stopRequested' | 'resumed' | 'loopEnded' | 'close'
  >
  handoffs: LoopHandoffSources
  referee?: LoopRefereeSources
  /** What a race worker's operation really ran; null when unknown. Without it no loop may race. */
  raceWorker?(opId: string): LoopRaceWorkerSession | null
  /** Takes a loop's races at the boundary between two of its iterations. */
  raceTurns?: LoopRaceTurns
  /** The race worker whose applied files the loop's own checks measure; undefined for its own work. */
  verifies?(loopId: string): string | undefined
  targets(worktreeId: string): Promise<LoopTargets>
  /** Evidence for the prompt of a loop with `flowQueries`. It never throws. */
  flowQueries?: LoopFlowQueries
  changed(loopId: string): void
  notify(loop: StoredLoop, event: LoopNotifyEvent, detail?: string): void
  now?(): number
  sleep?(ms: number, signal: AbortSignal): Promise<void>
  pollMs?: number
}

export type PaneRef = { handle: string; ptyId: string }

export type IterationContext = {
  n: number
  attempt: number
  startedAt: number
  loop: StoredLoop
  targets: LoopTargets | null
  before: TreeSnapshot | null
  /** Adaptive loops only: where protected paths are checked from; see `uncheckedSince`. */
  uncheckedSince?: TreeSnapshot | null
  usageBefore: UsageTotals | null
  /** Set once the evidence was gathered. */
  usageAfter?: UsageTotals | null
  /** Adaptive loops only: what the attempt is measured against. */
  origin?: AttemptOrigin
  error: string | null
  promptSent?: string
  /** What the host last verified about an adaptive objective. */
  objectiveStatus?: string[]
  /** Paid attempts only: what the host asks for in the agent's reply. */
  replyRequests?: string[]
}
