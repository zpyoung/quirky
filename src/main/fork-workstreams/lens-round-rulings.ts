import type {
  FixPacketSpec,
  LedgerEntry,
  LensRoundRecord,
  Ruling,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  lensRoundError,
  listRounds,
  requireDraftRound,
  requireDraftStage,
  requireRound,
  type RoundOwner,
  type RoundSelector
} from './lens-round-locate'
import {
  assertOrchestrator,
  requireActiveStage,
  resolveWorkstreamIdForCaller,
  type PipelineRuntimeContext
} from './pipeline-context'
import type { PipelineCaller } from './pipeline-stage-helpers'
import { workstreamError } from './workstream-escalation-port'
import type { DispatchInput, MemberKind, ScopedWorker } from './scoped-worker'
import { applyRulings, needsFixPacket, vetoRuling as vetoLedgerEntry } from './rulings-ledger'

export type FixPacketDispatchTarget = {
  member: Member
  memberPath: string
  memberKind: MemberKind
  /** The member's green commit the fix worktree forks from. */
  base: string
}

/** What the caller supplies so packets can run as scoped workers (fixers or implementer cast). */
export type FixPacketDispatchPlan = {
  cast: DispatchInput['cast']
  width: number
  targets: Record<string, FixPacketDispatchTarget>
  heldLockPaths?: ReadonlySet<string>
}

const ACTIVE_PACKET_STATUSES: ReadonlySet<string> = new Set(['pending', 'running', 'accepted'])
const FAILED_PACKET_STATUSES: ReadonlySet<string> = new Set(['stopped', 'dropped', 'superseded'])

function coveredFindingIds(
  packets: readonly { findingIds: string[]; record: TaskRunRecord }[]
): string[] {
  return packets
    .filter((packet) => !FAILED_PACKET_STATUSES.has(packet.record.status))
    .flatMap((packet) => packet.findingIds)
}

function pendingRecord(): TaskRunRecord {
  return {
    status: 'pending',
    attempt: 0,
    base: null,
    headAtDispatch: null,
    worktreePath: null,
    branch: null,
    sessionId: null,
    treeHash: null,
    commit: null,
    mergeCommit: null,
    heldBy: [],
    stopReason: null,
    reworkRulings: [],
    waitingForSlotSince: null,
    degraded: null
  }
}

function reportedFindingIds(round: LensRoundRecord): string[] {
  return Object.values(round.lenses).flatMap(
    (lens) => lens.report?.findings.map((finding) => finding.id) ?? []
  )
}

function isRoundReady(round: LensRoundRecord): boolean {
  return Object.values(round.lenses).every((lens) => lens.status === 'reported')
}

/**
 * Records the orchestrator's ruling on every finding of the ready round, and nothing else.
 * Rulings must cover the round's findings exactly; a partial or foreign set is refused.
 */
export async function submitRulings(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: RoundSelector & { stageId?: string; rulings: Ruling[] },
  caller: PipelineCaller
): Promise<Workstream> {
  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  assertOrchestrator(workstream, caller)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)
  const located = requireRound(state, params, stage.name)
  if (!isRoundReady(located.round)) {
    throw lensRoundError('lens_round_not_ready', 'Every lens must report before rulings.')
  }
  if (located.round.rulingsComplete) {
    throw lensRoundError('rulings_already_submitted', 'This round already has its rulings.')
  }
  const findingIds = new Set(reportedFindingIds(located.round))
  const foreign = params.rulings.find((ruling) => !findingIds.has(ruling.findingId))
  if (foreign) {
    throw lensRoundError(
      'ruling_unknown_finding',
      `Finding ${foreign.findingId} is not in this round.`,
      'invalid_argument'
    )
  }
  const ruled = new Set(params.rulings.map((ruling) => ruling.findingId))
  const missing = [...findingIds].filter((findingId) => !ruled.has(findingId))
  if (missing.length > 0) {
    throw lensRoundError(
      'rulings_incomplete',
      `Rulings are missing for: ${missing.join(', ')}.`,
      'conflict',
      { missing }
    )
  }
  const at = new Date(ctx.now()).toISOString()
  return ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftState = requireDraftStage(draft, run.id, stage.id)
    const owner = requireDraftRound(draftState, located)
    if (owner.round.rulingsComplete || !isRoundReady(owner.round)) {
      throw lensRoundError('lens_round_changed', 'The lens round changed during this operation.')
    }
    draft.rulingsLedger = applyRulings(
      draft.rulingsLedger ?? [],
      params.rulings,
      'orchestrator',
      at
    )
    owner.round.rulingsComplete = true
    draft.pipelineRun!.updatedAt = at
  })
}

function describeFix(entry: LedgerEntry): string {
  const { finding } = entry
  const where = finding.location ? ` at ${finding.location}` : ''
  return `- ${finding.id} (${finding.severity}) ${finding.title}${where}: ${finding.detail}`
}

function overlappingPaths(groups: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>()
  const clashes = new Set<string>()
  for (const group of groups) {
    for (const path of new Set(group)) {
      if (seen.has(path)) {
        clashes.add(path)
      }
      seen.add(path)
    }
  }
  return [...clashes]
}

type PacketAcceptanceInput = {
  workstream: Pick<Workstream, 'rulingsLedger'>
  stageId: string
  state: StageRunState
  round: LensRoundRecord
  packets: readonly FixPacketSpec[]
  heldLockPaths: ReadonlySet<string> | undefined
}

/**
 * Refuses packets that leave an accepted finding uncovered or doubly covered, reuse a packet id, or
 * touch files that active packets or held locks already own. A finding whose packets all ended
 * stopped, dropped or superseded needs a new packet; those packet ids stay reserved. Run against the current round state
 * both before and inside the store, so a concurrent submission cannot slip past the first check.
 */
function assertPacketsAcceptable(input: PacketAcceptanceInput): void {
  const { workstream, stageId, state, round, packets } = input
  const roundIds = new Set(reportedFindingIds(round))
  const packetedHere = new Set(coveredFindingIds(round.fixPackets))
  const packetedAnywhere = new Set(
    listRounds(state).flatMap((owner) => coveredFindingIds(owner.round.fixPackets))
  )
  const needed = (workstream.rulingsLedger ?? [])
    .filter((entry) => {
      const findingId = entry.finding.id
      return (
        entry.stageId === stageId &&
        needsFixPacket(entry) &&
        ((roundIds.has(findingId) && !packetedHere.has(findingId)) ||
          (entry.vetoedAt !== null && !packetedAnywhere.has(findingId)))
      )
    })
    .map((entry) => entry.finding.id)
  const assigned = packets.flatMap((packet) => packet.findingIds)
  const neededSet = new Set(needed)
  const uncovered = needed.filter((findingId) => !assigned.includes(findingId))
  const unexpected = assigned.filter(
    (findingId, index) => !neededSet.has(findingId) || assigned.indexOf(findingId) !== index
  )
  if (uncovered.length > 0 || unexpected.length > 0) {
    throw lensRoundError(
      'fix_packets_incomplete',
      'Every accepted finding must be in exactly one packet.',
      'conflict',
      { uncovered, unexpected }
    )
  }

  const existing = round.fixPackets
  const packetIds = [...existing, ...packets].map((packet) => packet.id)
  if (new Set(packetIds).size !== packetIds.length) {
    throw lensRoundError(
      'fix_packet_id_duplicate',
      'Fix packet ids must be unique in a round.',
      'invalid_argument'
    )
  }
  const activeScopes = existing
    .filter((packet) => ACTIVE_PACKET_STATUSES.has(packet.record.status))
    .map((packet) => packet.scopeFiles)
  const clashes = overlappingPaths([
    ...packets.map((packet) => packet.scopeFiles),
    ...activeScopes,
    [...(input.heldLockPaths ?? [])]
  ])
  if (clashes.length > 0) {
    throw lensRoundError(
      'fix_packets_overlap',
      `Fix packets share files: ${clashes.join(', ')}.`,
      'conflict',
      { paths: clashes }
    )
  }
}

const dispatchChains = new WeakMap<PipelineRuntimeContext, Map<string, Promise<unknown>>>()

/**
 * Runs fix-packet dispatch for one stage one caller at a time, so a submission and a scheduler
 * pass never launch the same pending packet twice.
 */
export async function serializeFixDispatch<T>(
  ctx: PipelineRuntimeContext,
  workstreamId: string,
  stageId: string,
  work: () => Promise<T>
): Promise<T> {
  const chains = dispatchChains.get(ctx) ?? new Map<string, Promise<unknown>>()
  dispatchChains.set(ctx, chains)
  const key = `${workstreamId}:${stageId}`
  const run = (chains.get(key) ?? Promise.resolve()).catch(() => undefined).then(work)
  chains.set(key, run)
  try {
    return await run
  } finally {
    if (chains.get(key) === run) {
      chains.delete(key)
    }
  }
}

export type FixPacketDispatchRequest = {
  workstream: Workstream
  stage: PipelineStage
  owner: Pick<RoundOwner, 'checkpointId' | 'round'>
  packet: FixPacketSpec
  plan: Pick<FixPacketDispatchPlan, 'cast' | 'targets' | 'heldLockPaths'>
}

/** The record a packet keeps when its dispatch failed; the reason is what the orchestrator sees. */
export function stoppedPacketRecord(error: unknown): TaskRunRecord {
  const reason = error instanceof Error ? error.message : 'dispatch failed'
  return { ...pendingRecord(), status: 'stopped', stopReason: reason }
}

/** Launches one fix packet as a 'fix' scoped worker; throws when the worker cannot start. */
export async function dispatchFixPacket(
  worker: ScopedWorker,
  request: FixPacketDispatchRequest
): Promise<TaskRunRecord> {
  const { workstream, stage, owner, packet, plan } = request
  const target = plan.targets[packet.memberKey]
  if (!target) {
    throw new Error(`no dispatch target for member ${packet.memberKey}`)
  }
  const ledger = new Map((workstream.rulingsLedger ?? []).map((entry) => [entry.finding.id, entry]))
  const findings = packet.findingIds.flatMap((findingId) => {
    const entry = ledger.get(findingId)
    return entry ? [describeFix(entry)] : []
  })
  return worker.dispatch({
    workstream,
    stage,
    member: target.member,
    memberPath: target.memberPath,
    memberKind: target.memberKind,
    taskId: `${owner.checkpointId ?? stage.id}-r${owner.round.round}-${packet.id}`,
    kind: 'fix',
    base: target.base,
    scopeFiles: packet.scopeFiles,
    contract: [packet.brief, '', 'Findings to fix:', ...findings].join('\n'),
    acceptance: packet.acceptance,
    cast: plan.cast,
    attempt: 1,
    heldLockPaths: plan.heldLockPaths ?? new Set()
  })
}

/**
 * Checks that packets cover each accepted finding exactly once and touch disjoint files, stores
 * them, then dispatches up to `width` as 'fix' scoped workers. Packets beyond the width stay
 * pending for the scheduler; a dispatch that fails is recorded as a stopped packet.
 */
export async function submitFixPackets(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: RoundSelector & { stageId?: string; packets: FixPacketSpec[] } & FixPacketDispatchPlan,
  caller: PipelineCaller,
  worker: ScopedWorker
): Promise<Workstream> {
  const workstreamId = await resolveWorkstreamIdForCaller(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  assertOrchestrator(workstream, caller)
  const { run, stage, state } = requireActiveStage(workstream, params.stageId)
  const located = requireRound(state, params, stage.name)
  const { packets } = params
  if (!located.round.rulingsComplete) {
    throw lensRoundError('rulings_incomplete', 'Submit rulings before fix packets.')
  }

  assertPacketsAcceptable({
    workstream,
    stageId: stage.id,
    state,
    round: located.round,
    packets,
    heldLockPaths: params.heldLockPaths
  })
  const untargeted = packets.find((packet) => !params.targets[packet.memberKey])
  if (untargeted) {
    throw lensRoundError(
      'fix_packet_member_unknown',
      `Fix packet ${untargeted.id} names member ${untargeted.memberKey}, which has no dispatch target.`,
      'invalid_argument'
    )
  }
  if (packets.length === 0) {
    return workstream
  }

  const at = new Date(ctx.now()).toISOString()
  const stored = await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
    const draftState = requireDraftStage(draft, run.id, stage.id)
    const owner = requireDraftRound(draftState, located)
    if (!owner.round.rulingsComplete) {
      throw lensRoundError('lens_round_changed', 'The lens round changed during this operation.')
    }
    assertPacketsAcceptable({
      workstream: draft,
      stageId: stage.id,
      state: draftState,
      round: owner.round,
      packets,
      heldLockPaths: params.heldLockPaths
    })
    for (const packet of packets) {
      owner.round.fixPackets.push({ ...structuredClone(packet), record: pendingRecord() })
    }
    draft.pipelineRun!.updatedAt = at
  })

  await serializeFixDispatch(ctx, workstreamId, stage.id, async () => {
    const fresh = ctx.deps.workstreams.get(workstreamId).workstream
    const round = requireDraftRound(requireDraftStage(fresh, run.id, stage.id), located).round
    const running = round.fixPackets.filter((packet) => packet.record.status === 'running').length
    const stillPending = new Set(
      round.fixPackets.filter((packet) => packet.record.status === 'pending').map((p) => p.id)
    )
    const toDispatch = packets
      .filter((packet) => stillPending.has(packet.id))
      .slice(0, Math.max(0, params.width - running))
    const dispatched = new Map<string, TaskRunRecord>()
    for (const packet of toDispatch) {
      try {
        const record = await dispatchFixPacket(worker, {
          workstream: stored,
          stage,
          owner: located,
          packet,
          plan: params
        })
        dispatched.set(packet.id, record)
      } catch (error) {
        dispatched.set(packet.id, stoppedPacketRecord(error))
      }
    }

    try {
      await ctx.deps.workstreams.mutate(workstreamId, (draft) => {
        const draftState = requireDraftStage(draft, run.id, stage.id)
        const owner = requireDraftRound(draftState, located)
        for (const packet of owner.round.fixPackets) {
          const record = dispatched.get(packet.id)
          if (record) {
            packet.record = record
          }
        }
      })
    } catch (error) {
      for (const [packetId, record] of dispatched) {
        const memberKey = packets.find((packet) => packet.id === packetId)?.memberKey ?? ''
        await worker
          .discard(record, params.targets[memberKey]?.memberPath ?? '')
          .catch(() => undefined)
      }
      throw error
    }
  })
  return ctx.deps.workstreams.get(workstreamId).workstream
}

/**
 * User-only veto of a ruling. It stamps the ledger entry; the vetoed entry with no packet yet is
 * the follow-up packet request the next `submitFixPackets` must cover. Running work is untouched.
 */
export async function vetoRuling(
  ctx: PipelineRuntimeContext,
  id: string,
  params: { findingId: string },
  caller: PipelineCaller
): Promise<Workstream> {
  if (caller.agentSessionId !== null || caller.userTransport !== true) {
    throw workstreamError('caller_not_allowed', 'Only the user can veto a ruling.')
  }
  const { workstream } = ctx.deps.workstreams.get(id)
  if (workstream.archivedAt !== null) {
    throw workstreamError('workstream_archived', 'This workstream is archived.')
  }
  const entry = (workstream.rulingsLedger ?? []).find(
    (candidate) => candidate.finding.id === params.findingId
  )
  if (!entry) {
    throw lensRoundError(
      'finding_not_found',
      `No ledger entry for ${params.findingId}.`,
      'not_found'
    )
  }
  if (entry.ruling === null) {
    throw lensRoundError('finding_not_ruled', `Finding ${params.findingId} has no ruling to veto.`)
  }
  if (entry.vetoedAt !== null) {
    return workstream
  }
  const at = new Date(ctx.now()).toISOString()
  return ctx.deps.workstreams.mutate(id, (draft) => {
    const current = (draft.rulingsLedger ?? []).find(
      (candidate) => candidate.finding.id === params.findingId
    )
    if (!current || current.ruling === null) {
      throw lensRoundError(
        'finding_not_found',
        `No ruled entry for ${params.findingId}.`,
        'not_found'
      )
    }
    draft.rulingsLedger = vetoLedgerEntry(draft.rulingsLedger ?? [], params.findingId, at)
  })
}
