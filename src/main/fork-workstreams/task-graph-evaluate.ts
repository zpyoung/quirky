import type { EvaluateResult } from './scoped-worker'
import { emitSignal } from './pipeline-context'
import { retryItem } from './task-graph-dispatch'
import {
  commitRecord,
  mergeGateCache,
  readPassView,
  stopItem,
  type PassEnv
} from './task-graph-engine'
import { listWorkItems, type WorkItem } from './task-graph-model'

const MAX_ATTEMPTS = 2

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

async function evaluateItem(env: PassEnv, item: WorkItem): Promise<void> {
  const view = readPassView(env)
  const target = env.targets.get(item.memberKey)
  if (!view) {
    return
  }
  if (!target) {
    await stopItem(env, item, 'its member is not available on this host')
    return
  }
  let result: EvaluateResult
  try {
    result = await env.worker.evaluateReturn(item.record, {
      scopeFiles: item.scopeFiles,
      acceptance: item.acceptance,
      memberKind: target.kind,
      ...(view.run.gateCache ? { cache: view.run.gateCache } : {})
    })
  } catch (error) {
    await stopItem(
      env,
      item,
      `audit failed: ${error instanceof Error ? error.message : String(error)}`
    )
    return
  }

  if (result.outcome === 'accepted') {
    const { record, cacheUpdates } = result
    await commitRecord(
      env,
      item.key,
      (current) => ({
        ...record,
        heldBy: current.heldBy,
        reworkRulings: current.reworkRulings
      }),
      (draft) => mergeGateCache(draft, cacheUpdates)
    )
    emitSignal(
      env.ctx,
      env.wsId,
      'stage-task-returned',
      `${env.stageId}:${item.key}:a${item.record.attempt}`,
      `${item.key} returned and passed its audit`,
      false
    )
    return
  }

  if (result.outcome === 'acceptance-failed') {
    const { cacheUpdates } = result
    await commitRecord(
      env,
      item.key,
      (record) => record,
      (draft) => mergeGateCache(draft, cacheUpdates)
    )
    if (item.record.attempt < MAX_ATTEMPTS && target.kind === 'git') {
      const outcome = await retryItem(env, item, result)
      if (outcome === 'dispatched' || outcome === 'stopped') {
        return
      }
      await stopItem(env, item, 'the automatic retry could not launch')
      return
    }
  }
  await stopItem(env, item, stopReasonFor(result))
}

/** Audits every running record whose session has ended; accepted records wait for the merge step. */
export async function evaluateReturned(env: PassEnv): Promise<void> {
  const view = readPassView(env)
  if (!view) {
    return
  }
  for (const item of listWorkItems(view.graph)) {
    const { sessionId } = item.record
    if (item.record.status !== 'running' || sessionId === null) {
      continue
    }
    const returned =
      env.returnedSessionIds.has(sessionId) || !(await env.ctx.deps.isSessionAlive(sessionId))
    if (returned) {
      await evaluateItem(env, item)
    }
  }
}
