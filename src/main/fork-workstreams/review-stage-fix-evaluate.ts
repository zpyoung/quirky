import type { TaskRunRecord } from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type { StageSessionBinding } from '../../shared/fork-workstreams/workstream-pipeline-types'
import { resolveStageCast } from './pipeline-member-selection'
import {
  commitPacket,
  mergeGateCache,
  nowIso,
  packetKey,
  readFixView,
  listPackets,
  stopPacket,
  type FixEnv,
  type FixMemberTarget,
  type PacketRef
} from './review-stage-fix-env'
import type { EvaluateResult } from './scoped-worker'

const MAX_ATTEMPTS = 2
const NO_LOCKS: ReadonlySet<string> = new Set()

type Failure = Extract<EvaluateResult, { outcome: 'acceptance-failed' }>

function stopReasonFor(result: Exclude<EvaluateResult, { outcome: 'accepted' }>): string {
  switch (result.outcome) {
    case 'head-moved':
      return 'the worker committed or moved HEAD'
    case 'scope-violation':
      return `changed files outside its scope: ${result.outside.join(', ')}`
    case 'tree-mismatch':
      return 'the worktree changed while it was being audited'
    case 'acceptance-failed':
      return `acceptance failed: ${result.command}`
  }
}

function findingLines(env: FixEnv, ref: PacketRef): string[] {
  const { workstream } = env.ctx.deps.workstreams.get(env.wsId)
  const ids = new Set(ref.packet.findingIds)
  return (workstream.rulingsLedger ?? [])
    .filter((entry) => ids.has(entry.finding.id))
    .map(
      ({ finding }) => `- ${finding.id} (${finding.severity}) ${finding.title}: ${finding.detail}`
    )
}

/** The one automatic retry: a fresh session in the same worktree with the failure in its brief. */
async function retryPacket(
  env: FixEnv,
  ref: PacketRef,
  target: FixMemberTarget,
  failure: Failure
): Promise<string | null> {
  const view = readFixView(env)
  if (!view) {
    return 'the stage moved on'
  }
  const cast = await resolveStageCast(env.ctx, {
    workstream: view.workstream,
    cast: view.config.fixers.cast ?? view.stage.cast,
    override: view.state.castOverrides.fix ?? null,
    role: 'fix',
    stageSkill: null,
    allowPromptOnly: true,
    isRemoteMember: false,
    memberPath: target.path,
    authorFamilies: []
  })
  if (!cast.ok) {
    return 'the automatic retry could not launch'
  }
  const { packet } = ref
  const contract = [
    packet.brief,
    '',
    'Findings to fix:',
    ...findingLines(env, ref),
    '',
    'Your previous attempt failed acceptance when Quirky ran it. Fix it in this worktree.',
    `Failed command: ${failure.command}`,
    failure.outputTail
  ].join('\n')
  let next: TaskRunRecord
  try {
    next = await env.worker.dispatch({
      workstream: view.workstream,
      stage: view.stage,
      member: target.member,
      memberPath: target.path,
      memberKind: target.kind,
      taskId: `${env.stageId}-${packetKey(ref)}`,
      kind: 'fix',
      base: packet.record.base ?? '',
      scopeFiles: packet.scopeFiles,
      contract,
      acceptance: packet.acceptance,
      cast: { agent: cast.agent, model: cast.model, effort: cast.effort },
      attempt: packet.record.attempt + 1,
      heldLockPaths: NO_LOCKS,
      record: packet.record
    })
  } catch (error) {
    return `dispatch failed: ${error instanceof Error ? error.message : String(error)}`
  }
  const { sessionId } = next
  if (sessionId === null) {
    return 'dispatch returned no session'
  }
  const at = nowIso(env.ctx)
  const binding: StageSessionBinding = {
    sessionId,
    role: 'fix',
    memberKey: target.member.workspaceKey,
    hostId: target.member.hostId,
    surface: 'chat',
    agent: cast.agent,
    model: cast.model,
    family: cast.family,
    castReason: cast.reason,
    round: null,
    relaunchOf: null,
    taintedAsAuthor: false,
    startedAt: at,
    endedAt: null
  }
  let applied: boolean
  try {
    applied = await commitPacket(
      env,
      ref,
      () => next,
      (draft) => {
        draft.pipelineRun?.stages[env.stageId]?.sessions.push(binding)
      }
    )
  } catch (error) {
    await env.ctx.deps.stopSession(sessionId).catch(() => undefined)
    throw error
  }
  if (!applied) {
    await env.ctx.deps.stopSession(sessionId).catch(() => undefined)
    return 'the packet changed during the retry'
  }
  return null
}

async function evaluatePacket(env: FixEnv, ref: PacketRef): Promise<void> {
  const view = readFixView(env)
  const target = env.targets.get(ref.packet.memberKey)
  if (!view) {
    return
  }
  if (!target) {
    await stopPacket(env, ref, 'its member is not available on this host')
    return
  }
  let result: EvaluateResult
  try {
    result = await env.worker.evaluateReturn(ref.packet.record, {
      scopeFiles: ref.packet.scopeFiles,
      acceptance: ref.packet.acceptance,
      memberKind: target.kind,
      ...(view.run.gateCache ? { cache: view.run.gateCache } : {})
    })
  } catch (error) {
    await stopPacket(
      env,
      ref,
      `audit failed: ${error instanceof Error ? error.message : String(error)}`
    )
    return
  }

  if (result.outcome === 'accepted') {
    const { record, cacheUpdates } = result
    // a folder member's change is already in place, so there is nothing to merge
    const status = target.kind === 'folder' ? 'merged' : 'accepted'
    await commitPacket(
      env,
      ref,
      () => ({ ...record, status }),
      (draft) => mergeGateCache(draft, cacheUpdates)
    )
    return
  }

  if (result.outcome === 'acceptance-failed') {
    const { cacheUpdates } = result
    await commitPacket(
      env,
      ref,
      (record) => record,
      (draft) => mergeGateCache(draft, cacheUpdates)
    )
    if (ref.packet.record.attempt < MAX_ATTEMPTS && target.kind === 'git') {
      const failed = await retryPacket(env, ref, target, result)
      if (failed === null) {
        return
      }
      await stopPacket(env, ref, failed)
      return
    }
  }
  await stopPacket(env, ref, stopReasonFor(result))
}

/** Audits every running packet whose session has ended; accepted packets wait for the merge step. */
export async function evaluateReturned(env: FixEnv): Promise<void> {
  const view = readFixView(env)
  if (!view) {
    return
  }
  for (const ref of listPackets(view.review)) {
    const { sessionId, status } = ref.packet.record
    if (status !== 'running' || sessionId === null) {
      continue
    }
    const returned =
      env.returnedSessionIds.has(sessionId) || !(await env.ctx.deps.isSessionAlive(sessionId))
    if (returned) {
      await evaluatePacket(env, ref)
    }
  }
}
