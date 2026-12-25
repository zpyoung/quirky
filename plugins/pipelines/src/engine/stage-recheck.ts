import type { ExecutionSnapshotStateResult } from '@quirky/plugin-sdk'
import type { ScopeMember } from '../contracts/workstreams-scope-v1'
import type { PipelineStage } from '../domain/pipeline-schema'
import {
  assessAcceptedProof,
  proofBindings,
  recordedHeads,
  requiredProofStages,
  type AcceptedProof,
  type MemberObservations
} from '../gates/accepted-proof'
import {
  gateCheckName,
  gateCheckResult,
  hasProvenBaseFailure,
  unconfirmedReason
} from '../gates/gate-check-result'
import type { GateEvaluationSummary, GateExecutionPorts } from '../gates/gate-evaluator'
import { evaluateObservedStageGate, observeMembers } from '../gates/observed-stage-gate'
import { coveredCriteria } from '../replay/stage-records'
import { sha256Hex } from '../store/pipelines-db'
import { affectedRequirements, brokenProofText } from './broken-proof'
import type {
  BrokenProof,
  MemberGateCheckResult,
  PipelineRunRecord,
  StageRecheck,
  StageRunState
} from './run-state'
import type { PipelineRunStore } from './run-store'
import { changedDuringCheck } from './stage-proof'

type RecheckDeps = {
  runs: PipelineRunStore
  gates: GateExecutionPorts
  nowIso: () => string
  /** False once the run, stage, round, attempt or scope epoch the caller started from has moved. */
  isCurrent: (run: PipelineRunRecord) => boolean
  /** False once the workstream has other members or another lifecycle than the caller read. */
  hasSameScope: () => Promise<boolean>
}

export type RecheckedProof = {
  /** The workspaces as they were once the last check had ended. */
  after: MemberObservations
  /** A workspace moved while earlier checks ran, so none of this says anything about it now. */
  moved: boolean
  broken: BrokenProof[]
  asks: { stageId: string; memberKey: string; change: string }[]
  isExhausted: boolean
}

/** The check passed, on a workspace that could not be read around it. */
const COMMIT_UNCONFIRMED = 'commit_unconfirmed'

const REASONS: Record<string, string> = {
  folder_manifest_unknown: 'a folder has no commit to compare',
  dirty_content_unknown: 'it has uncommitted changes',
  member_missing: 'it is no longer in the workstream'
}

function resultsFor(state: StageRunState, stage: PipelineStage, member: ScopeMember) {
  const check = gateCheckName(stage)
  return state.gateResults.filter(
    (result) =>
      result.check === check &&
      result.memberKey === member.memberKey &&
      result.hostId === member.hostId
  )
}

/** A failure at an unchanged commit stands, unless the owner has since asked to try again. */
function mayRepeat(state: StageRunState, failed: MemberGateCheckResult): boolean {
  return state.decisions.some(
    ({ optionId, settledAt }) =>
      (optionId === 'retry' || optionId === 'keep-trying') && (settledAt ?? '') > failed.at
  )
}

/** Work and fix attempts that started on the workspace after its last proof, in any stage. */
function repairsSince(run: PipelineRunRecord, memberKey: string, since: string | undefined) {
  return Object.values(run.stages)
    .flatMap(({ sessions }) => sessions)
    .filter(
      (session) =>
        session.role !== 'check' &&
        (session.memberKey === null || session.memberKey === memberKey) &&
        since !== undefined &&
        session.startedAt > since
    )
    .sort((a, b) => (a.startedAt < b.startedAt ? -1 : 1))
    .flatMap(({ attemptKey }) => attemptKey ?? [])
    .slice(-64)
}

function newRecheck(
  run: PipelineRunRecord,
  neededBy: PipelineStage,
  stage: PipelineStage,
  member: ScopeMember,
  proof: AcceptedProof,
  to: string,
  nowIso: string
): StageRecheck {
  const state = run.stages[stage.id]!
  const waiting = run.stages[neededBy.id]!
  const used = [
    ...resultsFor(state, stage, member),
    ...(state.rechecks ?? []).filter(({ memberKey }) => memberKey === member.memberKey)
  ].map(({ attempt }) => attempt)
  const attempt = Math.max(0, ...used) + 1
  const repairs = repairsSince(run, member.memberKey, proof.result?.at)
  const kept = repairs.length === 0 && waiting.keptSession?.attempts === waiting.attempts
  return {
    id: `rck_${sha256Hex(JSON.stringify([run.runId, stage.id, member.memberKey, state.rechecks?.length ?? 0])).slice(0, 32)}`,
    memberKey: member.memberKey,
    hostId: member.hostId,
    attempt,
    neededBy: { stageId: neededBy.id, attempt: waiting.attempts + 1, round: waiting.round },
    reasons: [...proof.reasons],
    from: recordedHeads(state.gateResults, member.memberKey).at(-1) ?? null,
    to,
    repairs,
    ...(kept ? { keptSession: true as const } : {}),
    ...(run.requirements
      ? {
          requirements: {
            revision: run.requirements.revision,
            criteria: coveredCriteria(run.requirements, stage.id)
          }
        }
      : {}),
    startedAt: nowIso,
    outcome: 'running',
    finishedAt: null
  }
}

/** Repeats saved without a result: one is running, or a restart cut it short. */
export function openRechecks({ stages }: PipelineRunRecord): StageRecheck[] {
  return Object.values(stages)
    .flatMap(({ rechecks }) => rechecks ?? [])
    .filter(({ outcome }) => outcome === 'running')
}

/** A repeat that a restart cut short still counts, or a check that kills the plugin would run forever. */
export function closeInterruptedRechecks(run: PipelineRunRecord, nowIso: string): void {
  for (const recheck of openRechecks(run)) {
    recheck.outcome = 'interrupted'
    recheck.finishedAt = nowIso
  }
}

/** Notes, once, that the workspace is back at a commit whose check still counts. */
function noteReuse(
  deps: RecheckDeps,
  run: PipelineRunRecord,
  neededBy: PipelineStage,
  stage: PipelineStage,
  member: ScopeMember,
  proof: AcceptedProof,
  head: string,
  /** Its place in the stage's results, which only ever grow. */
  result: number
): void {
  const state = run.stages[stage.id]!
  const latest = resultsFor(state, stage, member).at(-1)
  const last = state.rechecks?.findLast(
    (recheck) => recheck.memberKey === member.memberKey && recheck.result !== undefined
  )
  const noted = last?.result ?? (latest ? state.gateResults.indexOf(latest) : -1)
  if (result === -1 || noted === result) {
    return
  }
  const nowIso = deps.nowIso()
  const reused = newRecheck(run, neededBy, stage, member, proof, head, nowIso)
  state.rechecks = [
    ...(state.rechecks ?? []),
    {
      ...reused,
      attempt: state.gateResults[result]!.attempt,
      reasons: ['input_restored'],
      outcome: 'reused',
      finishedAt: nowIso,
      result
    }
  ]
  deps.runs.commitRun(run, run.revision)
}

/** `late` when the run or its workstream moved on meanwhile, so the result is only noted as discarded. */
async function runAgain(
  deps: RecheckDeps,
  begun: PipelineRunRecord,
  stage: PipelineStage,
  member: ScopeMember,
  before: ExecutionSnapshotStateResult,
  recheck: StageRecheck
): Promise<MemberGateCheckResult | 'late' | null> {
  const { runs } = deps
  const { memberKey, hostId } = member
  const state = begun.stages[stage.id]!
  state.rechecks = [...(state.rechecks ?? []), recheck]
  // no higher revision, or the check of the stage that needs this would count as overtaken.
  runs.commitRun(begun, begun.revision)

  const gates = { ...deps.gates, nowIso: deps.nowIso }
  const bindings = proofBindings(begun, hostId)
  const stageState = { ...state, attempts: recheck.attempt - 1 }
  const hasFailedAtBase = hasProvenBaseFailure({
    ...bindings,
    stage,
    stageState,
    authorSessionIds: begun.authorSessionIds,
    member,
    observed: before
  })
  const { evaluation } = await evaluateObservedStageGate(
    begun,
    stage,
    stageState,
    [member],
    gates,
    false,
    gates,
    new Set(hasFailedAtBase ? [memberKey] : [])
  )
  const after = (await observeMembers(begun, [member], gates)).get(memberKey)
  const found = evaluation.results.find((result) => result.memberKey === memberKey)
  const hasSameScope = await deps.hasSameScope()

  const ended = runs.getRun(begun.projectKey, begun.runId)
  const own = ended?.stages[stage.id]?.rechecks?.find(({ id }) => id === recheck.id)
  if (!ended || !own) {
    return 'late'
  }
  own.finishedAt = deps.nowIso()
  own.elapsedMs = found?.elapsedMs
  own.runnerMs = found?.runnerMs
  const isLate = !hasSameScope || !deps.isCurrent(ended)
  if (isLate || !found || !after) {
    own.outcome = isLate ? 'discarded' : 'unavailable'
    runs.commitRun(ended, ended.revision)
    return isLate ? 'late' : null
  }
  const bind = (read: MemberGateCheckResult): MemberGateCheckResult => ({
    ...read,
    checkResult: gateCheckResult({
      ...bindings,
      runId: begun.runId,
      stage,
      stageState,
      result: read,
      observed: { before, after }
    })
  })
  const read = bind(
    changedDuringCheck(found, before, after)
      ? {
          ...found,
          outcome: 'check-error',
          reason: 'member_changed',
          diagnostic: 'The workspace changed before the check was accepted; discarded its result.'
        }
      : found
  )
  const result =
    read.outcome === 'verified' && read.checkResult?.input.kind !== 'git-worktree'
      ? bind({
          ...found,
          outcome: 'check-error',
          reason: COMMIT_UNCONFIRMED,
          diagnostic: `The check passed, but the commit it ran on could not be confirmed.\n${found.diagnostic}`
        })
      : read
  const { gateResults } = ended.stages[stage.id]!
  gateResults.push(result)
  own.result = gateResults.length - 1
  own.outcome =
    result.outcome === 'verified'
      ? 'passed'
      : result.outcome === 'failed'
        ? 'failed'
        : result.reason === 'member_changed'
          ? 'discarded'
          : 'unavailable'
  runs.commitRun(ended, ended.revision)
  return result
}

function hasMoved(from: MemberObservations, to: MemberObservations, memberKeys: readonly string[]) {
  return memberKeys.some((memberKey) => {
    const [before, now] = [from.get(memberKey), to.get(memberKey)]
    // what couldn't be confirmed before the checks ran has its own answer.
    return (
      !!before &&
      unconfirmedReason(before) === null &&
      (!now ||
        unconfirmedReason(now) !== null ||
        (before.state === 'git' && now.state === 'git' && before.headOid !== now.headOid))
    )
  })
}

/**
 * Before a stage passes, checks earlier proof again where its inputs have changed, one workspace at
 * a time. A result at the same inputs is reused, a failure at them stands, and what can be neither
 * confirmed nor repeated follows the earlier stage's policy. Null when no earlier stage asks for it,
 * and `late` when the run or its workstream moved on meanwhile.
 */
export async function recheckAcceptedProof(
  deps: RecheckDeps,
  { projectKey, runId }: PipelineRunRecord,
  stage: PipelineStage,
  members: readonly ScopeMember[],
  observed: MemberObservations
): Promise<RecheckedProof | 'late' | null> {
  const current = () => {
    const run = deps.runs.getRun(projectKey, runId)
    return run && deps.isCurrent(run) ? run : null
  }
  const initial = current()
  if (!initial) {
    return 'late'
  }
  const policies = new Map(
    requiredProofStages(initial, stage).flatMap((prior) =>
      prior.recheck ? [[prior.id, { prior, policy: prior.recheck }] as const] : []
    )
  )
  if (policies.size === 0) {
    return null
  }
  const found: RecheckedProof = {
    after: observed,
    moved: false,
    broken: [],
    asks: [],
    isExhausted: false
  }
  let hasRun = false
  const proofs = assessAcceptedProof(initial, stage, members, observed).filter(({ stageId }) =>
    policies.has(stageId)
  )

  for (const proof of proofs) {
    const run = current()
    const { prior, policy } = policies.get(proof.stageId) ?? {}
    if (!run) {
      return 'late'
    }
    if (!prior || !policy) {
      continue
    }
    if (proof.covered) {
      continue
    }
    const { memberKey } = proof
    const criteria = coveredCriteria(run.requirements, prior.id)
    const fail = (
      result: Pick<
        MemberGateCheckResult,
        'hostId' | 'check' | 'reason' | 'diagnostic' | 'inputFingerprint' | 'at'
      >
    ) =>
      found.broken.push({
        memberKey,
        hostId: result.hostId,
        check: result.check,
        reason: result.reason,
        diagnostic: result.diagnostic,
        inputFingerprint: result.inputFingerprint,
        at: result.at,
        attempt: run.stages[stage.id]!.attempts + 1,
        stageId: prior.id,
        requirements: criteria
      })
    const ask = (change: string) =>
      found.asks.push({
        stageId: prior.id,
        memberKey,
        change: `${change}${affectedRequirements(criteria)}`
      })
    const member = members.find((candidate) => candidate.memberKey === memberKey)
    const state = observed.get(memberKey)
    const head = state?.state === 'git' ? state.headOid : null
    const unconfirmed = (why: string) => {
      const text = `Quirky can't confirm that ${prior.name} still passes on ${member?.label ?? memberKey}, because ${why}.`
      if (policy.unavailable === 'ask') {
        ask(proof.change && proof.applicability === 'stale' && !head ? proof.change : text)
      } else {
        fail({
          hostId: member?.hostId ?? 'local',
          check: gateCheckName(prior),
          reason: 'proof_unconfirmed',
          diagnostic: text,
          inputFingerprint: head,
          at: deps.nowIso()
        })
      }
    }

    if (proof.applicability === 'applies') {
      if (member && head) {
        const place = proof.result
          ? initial.stages[prior.id]!.gateResults.indexOf(proof.result)
          : -1
        noteReuse(deps, run, stage, prior, member, proof, head, place)
      }
      continue
    }
    const failed = proof.applicability === 'not-certifying' && proof.result?.outcome === 'failed'
    if (failed && proof.result && !mayRepeat(run.stages[stage.id]!, proof.result)) {
      fail(proof.result)
      continue
    }
    const problem = member && state ? unconfirmedReason(state) : 'member_missing'
    if (!member || !state || !head || problem) {
      unconfirmed(REASONS[problem ?? ''] ?? 'its commit could not be read')
      continue
    }
    const checked = run.stages[prior.id]!
    const spent = (checked.rechecks ?? []).filter(
      (recheck) => recheck.memberKey === memberKey && recheck.outcome !== 'reused'
    ).length
    if (spent >= policy.max + (checked.extraRechecks ?? 0)) {
      found.isExhausted = true
      const again = `Its check has already run again ${spent} ${spent === 1 ? 'time' : 'times'}`
      if (proof.change && proof.applicability !== 'stale') {
        found.asks.push({ stageId: prior.id, memberKey, change: `${proof.change} ${again}.` })
      } else {
        ask(
          `${proof.change ?? `The ${prior.name} result no longer matches ${member.label}.`} ${again}, and the work keeps changing.`
        )
      }
      continue
    }
    hasRun = true
    const recheck = newRecheck(run, stage, prior, member, proof, head, deps.nowIso())
    const result = await runAgain(deps, run, prior, member, state, recheck)
    if (result === 'late') {
      return 'late'
    }
    if (!result) {
      unconfirmed('its check gave no result')
    } else if (result.outcome === 'failed') {
      fail(result)
    } else if (result.reason === 'member_changed') {
      found.moved = true
      break
    } else if (result.reason === COMMIT_UNCONFIRMED) {
      unconfirmed('its check passed, but the commit it ran on could not be confirmed')
    } else if (result.outcome !== 'verified') {
      const [why = result.reason] = result.diagnostic.trim().split('\n')
      unconfirmed(`its check could not run again: ${why.replace(/\.$/, '')}`)
    }
  }

  if (hasRun) {
    found.after = await observeMembers(initial, members, deps.gates)
    found.moved ||= hasMoved(
      observed,
      found.after,
      proofs.map(({ memberKey }) => memberKey)
    )
  }
  return found
}

/** What the rechecks make of a check that would have let its stage pass, and what to tell its agent. */
export function evaluationAfterRechecks(
  run: PipelineRunRecord,
  stage: PipelineStage,
  evaluation: GateEvaluationSummary,
  { moved, broken, asks, isExhausted }: RecheckedProof
): { evaluation: GateEvaluationSummary; message: string | null } {
  if (moved) {
    const reason = 'A workspace changed while earlier checks were running again.'
    return {
      evaluation: { ...evaluation, outcome: 'check-error', reason },
      message: `${reason} Hand the stage over again once nothing else is changing it.`
    }
  }
  if (broken.length > 0) {
    run.stages[stage.id]!.brokenProof = [...(run.stages[stage.id]!.brokenProof ?? []), ...broken]
    const reason = broken.map((entry) => brokenProofText(run, entry)).join(' ')
    return {
      evaluation: { ...evaluation, outcome: 'failed', reason },
      message: [
        `${reason} ${stage.name} can't pass until it does.`,
        ...broken.map(({ diagnostic }) => diagnostic)
      ].join('\n')
    }
  }
  return {
    evaluation:
      asks.length > 0 && isExhausted ? { ...evaluation, askAs: 'rechecks-exhausted' } : evaluation,
    message: asks.length > 0 ? asks.map(({ change }) => change).join(' ') : null
  }
}
