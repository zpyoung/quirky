import type {
  GateCacheEntry,
  GateRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import { selectGate } from '../../shared/fork-workstreams/pipeline-gate-selection'
import { createUlid, emitSignal } from './pipeline-context'
import {
  listPackets,
  mergeGateCache,
  nowIso,
  readFixView,
  requireDraftReview,
  type FixEnv,
  type FixMemberTarget,
  type PacketRef
} from './review-stage-fix-env'
import { haltMainTree } from './review-stage-fix-merge'

function unique(values: string[]): string[] {
  return [...new Set(values)]
}

/** Runs one gate under the member's lease, storing a 'running' record first and the result after. */
async function runGateRecord(
  env: FixEnv,
  memberKey: string,
  target: FixMemberTarget,
  run: { base: string; head: string; commands: string[]; timeoutSeconds: number }
): Promise<GateRecord | null> {
  const release = env.ctx.deps.gateRunner.lease.tryAcquire(memberKey)
  if (!release) {
    return null
  }
  const id = createUlid(env.ctx.now())
  const running: GateRecord = {
    id,
    kind: 'fix-batch',
    memberKey,
    base: run.base,
    head: run.head,
    commands: run.commands,
    result: 'running',
    via: 'local',
    ciRunUrl: null,
    failedCommand: null,
    outputTail: null,
    at: nowIso(env.ctx)
  }
  let finished: GateRecord = { ...running, result: 'check-error' }
  let cacheUpdates: Record<string, GateCacheEntry> = {}
  try {
    await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
      requireDraftReview(draft, env.runId, env.stageId).gates.push(running)
    })
    try {
      const gateCache = readFixView(env)?.run.gateCache
      const outcome = await env.runGate({
        repoPath: target.path,
        memberKey,
        kind: 'fix-batch',
        base: run.base,
        commands: run.commands,
        ci: null,
        timeoutSeconds: run.timeoutSeconds,
        head: run.head,
        remote: 'origin',
        ...(gateCache ? { cache: gateCache } : {}),
        ...(target.branch ? { branch: target.branch } : {}),
        now: () => new Date(env.ctx.now())
      })
      finished = { ...outcome.record, id }
      cacheUpdates = outcome.cacheUpdates
    } catch (error) {
      finished = {
        ...running,
        result: 'check-error',
        outputTail: error instanceof Error ? error.message : String(error)
      }
    }
    await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
      const review = requireDraftReview(draft, env.runId, env.stageId)
      const index = review.gates.findIndex((gate) => gate.id === id)
      if (index !== -1) {
        review.gates[index] = finished
      }
      mergeGateCache(draft, cacheUpdates)
    })
  } finally {
    release()
  }
  return finished
}

/** The packets whose merge commit sits between green and head, or every merged one when git cannot say. */
async function packetsSinceGreen(
  env: FixEnv,
  merged: PacketRef[],
  target: FixMemberTarget,
  green: string,
  head: string
): Promise<PacketRef[]> {
  const sinceGreen = new Set(await env.commitsBetween(target.path, green, head))
  const window = merged.filter(
    (ref) => ref.packet.record.mergeCommit !== null && sinceGreen.has(ref.packet.record.mergeCommit)
  )
  return window.length > 0 ? window : merged
}

/**
 * One fix-batch gate per member whose integration head is ahead of green; green advances only on a
 * pass. A red or errored gate holds green and wakes the orchestrator.
 */
export async function gateStep(env: FixEnv): Promise<void> {
  for (const [memberKey, target] of env.targets) {
    const view = readFixView(env)
    const head = view?.review.integrationHeadByMember[memberKey]
    const green = view?.review.greenByMember[memberKey]
    if (!view || target.kind !== 'git' || !head || !green || head === green) {
      continue
    }
    const attempted = view.review.gates.findLast(
      (gate) => gate.memberKey === memberKey && gate.head === head && gate.kind === 'fix-batch'
    )
    if (attempted?.result === 'failed') {
      continue
    }
    const merged = listPackets(view.review).filter(
      (ref) =>
        ref.packet.memberKey === memberKey &&
        ref.packet.record.status === 'merged' &&
        ref.packet.record.degraded === null
    )
    if ((await env.ctx.readGitHead(target.path)) !== head) {
      await haltMainTree(env, 'not at its integration head')
      return
    }
    if ((await env.ctx.readGitDirty(target.path)) !== false) {
      await haltMainTree(env, 'dirty')
      return
    }
    const window = await packetsSinceGreen(env, merged, target, green, head)
    const selection = selectGate({
      build: null,
      targetedTest: null,
      testGlob: null,
      acceptance: window.map((ref) => ref.packet.acceptance),
      ownedScope: unique(window.flatMap((ref) => ref.packet.scopeFiles)),
      changedPaths: [],
      testFilesAtHead: [],
      grepHits: () => []
    })
    const record = await runGateRecord(env, memberKey, target, {
      base: green,
      head,
      commands: selection.commands,
      timeoutSeconds: view.config.entryGate.timeoutSeconds
    })
    if (!record) {
      continue
    }
    if (record.result === 'passed') {
      await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
        const review = requireDraftReview(draft, env.runId, env.stageId)
        if (review.integrationHeadByMember[memberKey] === head) {
          review.greenByMember[memberKey] = head
        }
      })
    } else {
      emitSignal(
        env.ctx,
        env.wsId,
        'stage-gate-failed',
        `${env.stageId}:fix-batch:${record.id}`,
        `Fix-batch gate for ${memberKey} ${record.result}${record.failedCommand ? ` on ${record.failedCommand}` : ''}`,
        false
      )
    }
  }
}
