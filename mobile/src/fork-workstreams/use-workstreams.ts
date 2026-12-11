import { useEffect, useRef, useState } from 'react'
import { WORKSTREAMS_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/capability'
import { WORKSTREAM_LIAISON_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/liaison-capability'
import { WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/liaison-summary-capability'
import { WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY } from '../../../src/shared/fork-workstreams/pipeline-capability'
import type { LedgerEntry } from '../../../src/shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineRun,
  StageDecisionKind,
  StageGate
} from '../../../src/shared/fork-workstreams/workstream-pipeline-types'
import type { LiaisonSummaryVersion } from '../../../src/shared/fork-workstreams/liaison-summary-types'
import {
  workstreamDecisionAnswerResult,
  workstreamGetResult,
  workstreamListResult,
  workstreamReadDocResult,
  workstreamSummaryMarkSeenResult
} from '../../../src/shared/fork-workstreams/workstream-rpc-contract'
import { LOCAL_EXECUTION_HOST_ID } from '../../../src/shared/execution-host'
import type { WorkspaceKey } from '../../../src/shared/folder-workspace-types'
import type {
  Decision,
  StandingRule,
  WorkstreamLiaison
} from '../../../src/shared/fork-workstreams/workstream-decision-types'
import type {
  Member,
  Todo,
  WorkstreamDecisionAnswerParams,
  WorkstreamDocKind,
  WorkstreamSummary,
  WorkstreamSummaryMarkSeenParams
} from '../../../src/shared/fork-workstreams/workstream-types'
import { readHostMethodReply } from '../host-screen/host-sidebar-feed-operations'
import type { RpcClient } from '../transport/rpc-client'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc-operation'
import { rpcResultVariant } from '../transport/rpc-operation-result-reader'
import type { ConnectionState } from '../transport/types'
import { workspaceKeyOfRow } from '../worktree/workspace-list-sections'

const WORKSTREAMS_REFRESH_MS = 15_000

// A host that lacks these answers method_not_found, or forbidden from an older mobile allowlist;
// either means "no workstreams", never an error.
const workstreamListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.list-or-skip',
    method: 'workstream.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-list', workstreamListResult)
  })
)

const workstreamGetRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.get-or-skip',
    method: 'workstream.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-get', workstreamGetResult)
  })
)

const workstreamDecisionAnswerRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.decisionAnswer-or-skip',
    method: 'workstream.decisionAnswer',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-decision', workstreamDecisionAnswerResult)
  })
)

const workstreamSummaryMarkSeenRun = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.summaryMarkSeen-or-skip',
    method: 'workstream.summaryMarkSeen',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-summary-seen', workstreamSummaryMarkSeenResult)
  })
)

const workstreamDocRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'workstream.readDoc-or-skip',
    method: 'workstream.readDoc',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workstream-doc', workstreamReadDocResult)
  })
)

/**
 * An active workstream. The record fields hold their empty values (no members, todos, decisions or
 * rules, no liaison, liaison off) when its record could not be read this round.
 */
export type WorkstreamEntry = {
  summary: WorkstreamSummary
  members: readonly Member[]
  todos: readonly Todo[]
  decisions: readonly Decision[]
  rules: readonly StandingRule[]
  liaison: WorkstreamLiaison | null
  liaisonEnabled: boolean
  /** The host advertises `workstream-liaison.v1`. */
  liaisonCapable: boolean
  /** Oldest first; empty on a host that predates the summary. */
  liaisonSummaries: readonly LiaisonSummaryVersion[]
  liaisonSummarySeenVersion: number
  lastOrchestratorReportAt: string | null
  /** The orchestrator's chat session and its agent, once the host has started it. */
  orchestratorSessionId: string | null
  orchestratorAgent: string | null
  /** The host advertises `workstream-liaison-summary.v1`. */
  liaisonSummaryCapable: boolean
  pipelineRun?: PipelineRun | null
  rulingsLedger?: readonly LedgerEntry[]
  /** The host advertises `workstream-pipelines.v1`. */
  pipelinesCapable?: boolean
}

type WorkstreamHostCapabilities = {
  liaisonCapable: boolean
  liaisonSummaryCapable: boolean
  pipelinesCapable: boolean
}

export type WorkstreamDecisionAnswerRead =
  | { kind: 'answered'; decision: Decision }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

export type WorkstreamSummaryMarkSeenRead =
  | { kind: 'answered' }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

export type WorkstreamDocRead =
  | { kind: 'answered'; text: string }
  | { kind: 'unavailable' }
  | { kind: 'failed' }

const NO_ENTRIES: readonly WorkstreamEntry[] = []

export function hostSupportsWorkstreams(hostCapabilities: readonly string[]): boolean {
  return hostCapabilities.includes(WORKSTREAMS_RUNTIME_CAPABILITY)
}

export function hostSupportsWorkstreamLiaison(hostCapabilities: readonly string[]): boolean {
  return hostCapabilities.includes(WORKSTREAM_LIAISON_RUNTIME_CAPABILITY)
}

export function hostSupportsWorkstreamLiaisonSummary(hostCapabilities: readonly string[]): boolean {
  return hostCapabilities.includes(WORKSTREAM_LIAISON_SUMMARY_RUNTIME_CAPABILITY)
}

export function hostSupportsWorkstreamPipelines(hostCapabilities: readonly string[]): boolean {
  return hostCapabilities.includes(WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY)
}

/** Whether a list row opens the dashboard screen instead of the workstream's home session. */
export function opensLiaisonDashboard(entry: WorkstreamEntry): boolean {
  return entry.liaisonCapable
}

async function readEntries(
  client: RpcClient,
  capabilities: WorkstreamHostCapabilities
): Promise<{ kind: 'answered'; entries: WorkstreamEntry[] } | { kind: 'unavailable' | 'failed' }> {
  const listed = readHostMethodReply(
    await workstreamListRead.request(client, {}),
    workstreamListRead.interpret
  )
  if (listed.kind !== 'answered') {
    return { kind: listed.kind }
  }
  const active = listed.value.workstreams.filter((summary) => summary.archivedAt === null)
  const entries = await Promise.all(
    active.map(async (summary): Promise<WorkstreamEntry> => {
      const record = readHostMethodReply(
        await workstreamGetRead.request(client, { id: summary.id }),
        workstreamGetRead.interpret
      )
      if (record.kind !== 'answered') {
        return {
          summary,
          members: [],
          todos: [],
          decisions: [],
          rules: [],
          liaison: null,
          liaisonEnabled: false,
          liaisonSummaries: [],
          liaisonSummarySeenVersion: 0,
          lastOrchestratorReportAt: null,
          orchestratorSessionId: null,
          orchestratorAgent: null,
          pipelineRun: null,
          rulingsLedger: [],
          ...capabilities
        }
      }
      const { workstream } = record.value
      return {
        summary,
        members: workstream.members,
        todos: workstream.todos,
        decisions: workstream.decisions ?? [],
        rules: workstream.rules ?? [],
        liaison: workstream.liaison ?? null,
        liaisonEnabled: workstream.settings.liaisonEnabled ?? false,
        liaisonSummaries: workstream.liaisonSummaries ?? [],
        liaisonSummarySeenVersion: workstream.liaisonSummarySeenVersion ?? 0,
        lastOrchestratorReportAt: workstream.lastOrchestratorReportAt ?? null,
        orchestratorSessionId: workstream.orchestrator.agentSessionId,
        orchestratorAgent: workstream.orchestrator.agent,
        pipelineRun: workstream.pipelineRun ?? null,
        rulingsLedger: workstream.rulingsLedger ?? [],
        ...capabilities
      }
    })
  )
  return { kind: 'answered', entries }
}

/**
 * The host's active workstreams. Empty while loading, on a host that does not advertise
 * `workstreams.v1`, on one that refuses the methods, and after a failed read of a list never read
 * (a later failure keeps the last list, so one dropped reply never un-hides a member).
 */
export function useWorkstreams(args: {
  client: RpcClient | null
  connState: ConnectionState
  hostCapabilities: readonly string[]
}): readonly WorkstreamEntry[] {
  const { client, connState, hostCapabilities } = args
  const supported = hostSupportsWorkstreams(hostCapabilities)
  const liaisonCapable = hostSupportsWorkstreamLiaison(hostCapabilities)
  const liaisonSummaryCapable = hostSupportsWorkstreamLiaisonSummary(hostCapabilities)
  const pipelinesCapable = hostSupportsWorkstreamPipelines(hostCapabilities)
  const [entries, setEntries] = useState<readonly WorkstreamEntry[]>(NO_ENTRIES)
  const clientRef = useRef(client)
  clientRef.current = client

  useEffect(() => {
    setEntries(NO_ENTRIES)
    if (!client || connState !== 'connected' || !supported) {
      return
    }
    let stopped = false
    const refresh = async () => {
      const read = await readEntries(client, {
        liaisonCapable,
        liaisonSummaryCapable,
        pipelinesCapable
      }).catch(() => ({
        kind: 'failed' as const
      }))
      if (stopped || clientRef.current !== client) {
        return
      }
      if (read.kind === 'answered') {
        setEntries(read.entries)
      } else if (read.kind === 'unavailable') {
        setEntries(NO_ENTRIES)
      }
    }
    void refresh()
    const timer = setInterval(() => void refresh(), WORKSTREAMS_REFRESH_MS)
    return () => {
      stopped = true
      clearInterval(timer)
    }
  }, [client, connState, supported, liaisonCapable, liaisonSummaryCapable, pipelinesCapable])

  return entries
}

/** One of a workstream's context documents, read-only. */
export async function readWorkstreamDoc(
  client: RpcClient,
  id: string,
  doc: WorkstreamDocKind
): Promise<WorkstreamDocRead> {
  try {
    const reply = readHostMethodReply(
      await workstreamDocRead.request(client, { id, doc }),
      workstreamDocRead.interpret
    )
    return reply.kind === 'answered' ? { kind: 'answered', text: reply.value.text } : reply
  } catch {
    return { kind: 'failed' }
  }
}

/** Settles a decision waiting on you; the host settles its ask and signals the orchestrator. */
export async function answerWorkstreamDecision(
  client: RpcClient,
  params: WorkstreamDecisionAnswerParams
): Promise<WorkstreamDecisionAnswerRead> {
  try {
    const reply = readHostMethodReply(
      await workstreamDecisionAnswerRun.request(client, params),
      workstreamDecisionAnswerRun.interpret
    )
    return reply.kind === 'answered' ? { kind: 'answered', decision: reply.value.decision } : reply
  } catch {
    return { kind: 'failed' }
  }
}

/** Records the newest summary version you have seen; the host keeps the marker for every device. */
export async function markWorkstreamSummarySeen(
  client: RpcClient,
  params: WorkstreamSummaryMarkSeenParams
): Promise<WorkstreamSummaryMarkSeenRead> {
  try {
    const reply = readHostMethodReply(
      await workstreamSummaryMarkSeenRun.request(client, params),
      workstreamSummaryMarkSeenRun.interpret
    )
    return reply.kind === 'answered' ? { kind: 'answered' } : reply
  } catch {
    return { kind: 'failed' }
  }
}

/** The id a session route carries for a workspace: a worktree's bare id, a folder's full key. */
export function worktreeIdOfWorkspaceKey(workspaceKey: WorkspaceKey): string {
  return workspaceKey.startsWith('worktree:')
    ? workspaceKey.slice('worktree:'.length)
    : workspaceKey
}

/** The session route for a workstream's workspace, on the host the workspace runs on. */
export function workstreamSessionHref(args: {
  hostId: string
  workspaceKey: WorkspaceKey
  executionHostId: string
  name: string
}): string {
  const { hostId, workspaceKey, executionHostId, name } = args
  const worktreeId = worktreeIdOfWorkspaceKey(workspaceKey)
  const executionHost =
    executionHostId === LOCAL_EXECUTION_HOST_ID
      ? ''
      : `&executionHost=${encodeURIComponent(executionHostId)}`
  return `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}?name=${encodeURIComponent(name)}${executionHost}`
}

/** The active workstream that owns this workspace as its home or a member, if any. */
export function findWorkstreamOfWorkspace(
  entries: readonly WorkstreamEntry[],
  worktreeId: string,
  executionHostId: string
): WorkstreamEntry | null {
  const key = workspaceKeyOfRow(worktreeId)
  return (
    entries.find(({ summary, members }) =>
      [summary.home, ...members].some(
        (claim) => claim.hostId === executionHostId && claim.workspaceKey === key
      )
    ) ?? null
  )
}

export type StageBadgeTone = 'amber' | 'green' | 'red' | 'blue' | 'muted'

export type StageHandoffSummary = {
  stageName: string
  handoffNote: string
}

const STAGE_DECISION_LABELS: Record<StageDecisionKind, string> = {
  'stage-approval': 'Stage approval',
  'handoff-approval': 'Handoff approval',
  'round-cap': 'Round cap',
  'attempts-exhausted': 'Attempts exhausted',
  'check-errors': 'Check errors',
  'relaunches-exhausted': 'Relaunches exhausted',
  'stage-skip': 'Skip stage',
  'cast-fallback': 'Cast fallback',
  'missing-skill': 'Missing skill',
  'stuck-hard-limit': 'Session limit',
  'unanswered-question': 'Unanswered question',
  'graph-approval': 'Graph approval',
  'stage-stalled': 'Stage stalled'
}

function gateLabel(gate: StageGate): string {
  switch (gate.kind) {
    case 'approval':
      return 'your approval'
    case 'reviewer':
      return 'reviewer verdict'
    case 'orchestrator':
      return 'orchestrator'
    case 'evidence':
      switch (gate.check) {
        case 'test-fails-now':
          return 'test fails now'
        case 'fails-at-base-passes-now':
          return 'fails at base, passes now'
        case 'tests-pass':
          return 'tests pass'
        case 'draft-pr-open':
          return 'draft PR open'
        case 'shell':
          return 'shell check'
      }
  }
}

export function formatStageStatus(pipelineRun: PipelineRun): {
  text: string
  badge: string
  tone: StageBadgeTone
} {
  const { stages } = pipelineRun.definition
  const currentIndex =
    pipelineRun.currentStageId !== null
      ? stages.findIndex((stage) => stage.id === pipelineRun.currentStageId)
      : -1
  const currentStage = currentIndex >= 0 ? stages[currentIndex] : null
  const currentState = currentStage ? (pipelineRun.stages[currentStage.id] ?? null) : null

  let text = pipelineRun.definition.name
  if (currentStage !== null) {
    const base = `Stage ${currentIndex + 1} of ${stages.length} · ${currentStage.name}`
    const roundMax = currentStage.rounds
      ? currentStage.rounds.max + (currentState?.extraRounds ?? 0)
      : null
    const showRound =
      roundMax !== null &&
      currentState !== null &&
      currentState.round > 0 &&
      (currentState.status === 'in-round' ||
        currentState.status === 'checking-gate' ||
        currentState.status === 'waiting-on-you')
    text = showRound ? `${base} · round ${currentState.round}/${roundMax}` : base
  }

  if (pipelineRun.status === 'completed') {
    return { text, badge: 'completed', tone: 'green' }
  }
  if (pipelineRun.status === 'stopped') {
    return { text, badge: 'stopped', tone: 'red' }
  }
  if (currentState !== null) {
    switch (currentState.status) {
      case 'waiting-on-you':
        return { text, badge: 'waiting on you', tone: 'amber' }
      case 'checking-gate':
        return { text, badge: 'checking gate', tone: 'blue' }
      case 'passed':
        return { text, badge: 'passed', tone: 'green' }
      case 'skipped':
        return { text, badge: 'skipped', tone: 'muted' }
      case 'open':
      case 'in-round':
      case 'waiting': {
        const hasGateFailure =
          currentState.status === 'open' &&
          currentState.attempts > 0 &&
          currentState.gateResults.some(
            (result) => result.status === 'failed' || result.status === 'check-error'
          )
        if (hasGateFailure) {
          return { text, badge: 'gate failed', tone: 'red' }
        }
        return {
          text,
          badge: currentStage !== null ? gateLabel(currentStage.gate) : currentState.status,
          tone: 'muted'
        }
      }
    }
  }
  return { text, badge: pipelineRun.status, tone: 'muted' }
}

export function latestStageHandoff(pipelineRun: PipelineRun): StageHandoffSummary | null {
  const { stages } = pipelineRun.definition
  for (let i = stages.length - 1; i >= 0; i -= 1) {
    const stage = stages[i]
    const state = pipelineRun.stages[stage.id]
    if (
      state &&
      state.status !== 'skipped' &&
      state.handoffNote !== null &&
      state.handoffNote.trim() !== ''
    ) {
      return { stageName: stage.name, handoffNote: state.handoffNote }
    }
  }
  for (let i = stages.length - 1; i >= 0; i -= 1) {
    const stage = stages[i]
    const state = pipelineRun.stages[stage.id]
    if (state && state.handoffNote !== null && state.handoffNote.trim() !== '') {
      return { stageName: stage.name, handoffNote: state.handoffNote }
    }
  }
  return null
}

export function stageDecisionBadgeLabel(decision: Decision): string | null {
  if (!decision.stage) {
    return null
  }
  return STAGE_DECISION_LABELS[decision.stage.kind] ?? 'Stage decision'
}

export function stageDecisionContext(
  decision: Decision,
  pipelineRun: PipelineRun | null
): string | null {
  const meta = decision.stage
  if (!meta) {
    return null
  }
  const stageName =
    pipelineRun?.definition.stages.find((stage) => stage.id === meta.stageId)?.name ?? meta.stageId
  const parts = [stageName]
  if (meta.round !== null) {
    parts.push(`round ${meta.round}`)
  }
  if (meta.skill) {
    parts.push(`skill: ${meta.skill}`)
  }
  if (decision.floor === 'required-stage') {
    parts.push('Required stage')
  }
  return parts.join(' · ')
}
