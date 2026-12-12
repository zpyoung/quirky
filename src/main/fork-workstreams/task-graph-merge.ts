import type {
  CiGateSpec,
  GateCacheEntry,
  GateRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import {
  selectGate,
  type GateSelection,
  type GateSelectionInput
} from '../../shared/fork-workstreams/pipeline-gate-selection'
import { createUlid, emitSignal } from './pipeline-context'
import type { MergeResult } from './scoped-worker'
import {
  commitRecord,
  mergeGateCache,
  nowIso,
  pushActivity,
  readPassView,
  stopItem,
  type MemberTarget,
  type PassEnv
} from './task-graph-engine'
import { listWorkItems, requireDraftGraph, type WorkItem } from './task-graph-model'
import { isMergeable, memberSettled } from './task-graph-readiness'

type SuccessfulMerge = Extract<MergeResult, { mergeCommit: string }>

async function pauseMainTree(env: PassEnv, reason: string): Promise<void> {
  await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
    requireDraftGraph(draft, env.runId, env.stageId).mainTreePaused = true
  })
  emitSignal(
    env.ctx,
    env.wsId,
    'stage-main-tree-paused',
    `${env.stageId}:${env.ctx.now()}`,
    `Merges are paused: the main tree is ${reason}. Restore it, then the stage resumes.`,
    false
  )
}

/** Lifts the pause once every member's main tree is clean and sits at its integration head. */
export async function refreshMainTreePause(env: PassEnv): Promise<void> {
  const view = readPassView(env)
  if (!view?.graph.mainTreePaused) {
    return
  }
  for (const [memberKey, head] of Object.entries(view.graph.integrationHeadByMember)) {
    const target = env.targets.get(memberKey)
    if (
      target &&
      ((await env.ctx.readGitHead(target.path)) !== head ||
        (await env.ctx.readGitDirty(target.path)) !== false)
    ) {
      return
    }
  }
  await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
    requireDraftGraph(draft, env.runId, env.stageId).mainTreePaused = false
  })
}

async function commitMerge(env: PassEnv, item: WorkItem, merged: SuccessfulMerge): Promise<void> {
  const summary = `${item.key} merged${merged.cleanupError ? ` (worktree cleanup failed: ${merged.cleanupError})` : ''}`
  await commitRecord(
    env,
    item.key,
    () => merged.record,
    (draft, graph, at) => {
      graph.integrationHeadByMember[item.memberKey] = merged.mergeCommit
      pushActivity(draft, 'stage-task-merged', summary, item.key, at)
    }
  )
  if (item.kind === 'fix') {
    emitSignal(
      env.ctx,
      env.wsId,
      'stage-fix-packet-merged',
      `${env.stageId}:${item.key}`,
      `Fix packet ${item.key} merged`,
      false
    )
  }
}

/**
 * Merges accepted records one at a time onto members whose integration head was at green when the
 * pass began: checkpoint fix packets first, then mergeable tasks in plan order.
 */
export async function mergeStep(env: PassEnv): Promise<void> {
  const first = readPassView(env)
  if (!first || first.graph.mainTreePaused) {
    return
  }
  const settled = new Set(
    Object.keys(first.graph.integrationHeadByMember).filter((key) =>
      memberSettled(first.graph, key)
    )
  )
  const candidates = listWorkItems(first.graph)
    .filter((item) => item.record.status === 'accepted' && item.record.degraded === null)
    .toSorted((a, b) => Number(b.kind === 'fix') - Number(a.kind === 'fix'))
  for (const item of candidates) {
    const view = readPassView(env)
    const target = env.targets.get(item.memberKey)
    const head = view?.graph.integrationHeadByMember[item.memberKey]
    if (
      !view ||
      !target ||
      target.kind !== 'git' ||
      head === undefined ||
      !settled.has(item.memberKey)
    ) {
      continue
    }
    const task = view.graph.tasks.find((candidate) => candidate.id === item.key)
    if (item.kind === 'task' && !(task && isMergeable(view.graph, view.config, task))) {
      continue
    }
    let result: MergeResult
    try {
      result = await env.worker.merge(item.record, {
        repoPath: target.path,
        integrationHead: head,
        isMemberBusy: () => env.ctx.deps.isMemberBusy?.(item.memberKey) ?? false
      })
    } catch (error) {
      await stopItem(
        env,
        item,
        `merge failed: ${error instanceof Error ? error.message : String(error)}`
      )
      continue
    }
    if ('mergeCommit' in result) {
      await commitMerge(env, item, result)
    } else if (result.error === 'conflict') {
      await stopItem(env, item, 'merge conflict: a scope lock was violated')
    } else if (result.error === 'branch-moved') {
      await stopItem(env, item, 'its branch moved after the audit')
    } else if (result.error !== 'member-busy') {
      await pauseMainTree(
        env,
        result.error === 'main-tree-dirty' ? 'dirty' : 'not at its integration head'
      )
      return
    }
  }
}

export function unique(values: string[]): string[] {
  return [...new Set(values)]
}

/** Gate commands for a change set: SDD's select_gate with the grep lookups prefetched. */
export async function selectCommands(
  env: PassEnv,
  repoPath: string,
  input: Omit<GateSelectionInput, 'testFilesAtHead' | 'grepHits'>
): Promise<GateSelection> {
  const testFilesAtHead = input.testGlob ? await env.engine.listTestFiles(repoPath) : []
  const tokens = new Set<string>()
  selectGate({
    ...input,
    testFilesAtHead,
    grepHits: (token) => {
      tokens.add(token)
      return []
    }
  })
  const hits = new Map<string, string[]>()
  for (const token of tokens) {
    hits.set(token, await env.engine.grepFiles(repoPath, token))
  }
  return selectGate({ ...input, testFilesAtHead, grepHits: (token) => hits.get(token) ?? [] })
}

export type GateRun = { kind: GateRecord['kind']; base: string; head: string; commands: string[] }

/** Runs one gate under the member's lease, storing a 'running' record first and the result after. */
export async function runGateRecord(
  env: PassEnv,
  memberKey: string,
  target: MemberTarget,
  run: GateRun,
  limits: { ci: CiGateSpec | null; timeoutSeconds: number }
): Promise<GateRecord | null> {
  const release = env.ctx.deps.gateRunner.lease.tryAcquire(memberKey)
  if (!release) {
    return null
  }
  const view = readPassView(env)
  const id = createUlid(env.ctx.now())
  const at = nowIso(env.ctx)
  const running: GateRecord = {
    id,
    kind: run.kind,
    memberKey,
    base: run.base,
    head: run.head,
    commands: run.commands,
    result: 'running',
    via: limits.ci ? 'ci' : 'local',
    ciRunUrl: null,
    failedCommand: null,
    outputTail: null,
    at
  }
  let finished: GateRecord = { ...running, result: 'check-error' }
  let cacheUpdates: Record<string, GateCacheEntry> = {}
  try {
    await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
      requireDraftGraph(draft, env.runId, env.stageId).gates.push(running)
    })
    try {
      const outcome = await env.engine.runGate({
        repoPath: target.path,
        memberKey,
        kind: run.kind,
        base: run.base,
        commands: run.commands,
        ci: limits.ci,
        timeoutSeconds: limits.timeoutSeconds,
        head: run.head,
        remote: 'origin',
        ...(view?.run.gateCache ? { cache: view.run.gateCache } : {}),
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
      const graph = requireDraftGraph(draft, env.runId, env.stageId)
      const index = graph.gates.findIndex((gate) => gate.id === id)
      if (index !== -1) {
        graph.gates[index] = finished
      }
      mergeGateCache(draft, cacheUpdates)
    })
  } finally {
    release()
  }
  return finished
}

/** One merge gate per member whose integration head is ahead of green; green advances only on a pass. */
export async function gateStep(env: PassEnv): Promise<void> {
  for (const [memberKey, target] of env.targets) {
    const view = readPassView(env)
    const head = view?.graph.integrationHeadByMember[memberKey]
    const green = view?.graph.greenByMember[memberKey]
    if (!view || target.kind !== 'git' || !head || !green || head === green) {
      continue
    }
    const attempted = view.graph.gates.findLast(
      (gate) => gate.memberKey === memberKey && gate.head === head && gate.kind !== 'final'
    )
    if (attempted?.result === 'failed') {
      continue
    }
    const merged = listWorkItems(view.graph).filter(
      (item) =>
        item.memberKey === memberKey &&
        item.record.status === 'merged' &&
        item.record.degraded === null
    )
    const changed = await env.engine.changedBetween(
      target.path,
      green,
      head,
      unique(merged.flatMap((item) => item.scopeFiles))
    )
    const sinceGreen = new Set(await env.engine.commitsBetween(target.path, green, head))
    const window = merged.filter(
      (item) =>
        (item.record.mergeCommit !== null && sinceGreen.has(item.record.mergeCommit)) ||
        item.scopeFiles.some((path) => changed.includes(path))
    )
    const { gate } = view.config
    const selection = await selectCommands(env, target.path, {
      build: gate.build,
      targetedTest: gate.targetedTest,
      testGlob: gate.testGlob,
      acceptance: window.map((item) => item.acceptance),
      ownedScope: unique(window.flatMap((item) => item.scopeFiles)),
      changedPaths: changed
    })
    const kind =
      window.length > 0 && window.every((item) => item.kind === 'fix') ? 'fix-batch' : 'merge'
    const record = await runGateRecord(
      env,
      memberKey,
      target,
      { kind, base: green, head, commands: selection.commands },
      { ci: gate.mergeGateCi, timeoutSeconds: gate.timeoutSeconds }
    )
    if (!record) {
      continue
    }
    if (record.result === 'passed') {
      await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
        const graph = requireDraftGraph(draft, env.runId, env.stageId)
        if (graph.integrationHeadByMember[memberKey] === head) {
          graph.greenByMember[memberKey] = head
        }
      })
    }
    emitSignal(
      env.ctx,
      env.wsId,
      'stage-merge-gate',
      `${env.stageId}:${record.id}`,
      `Merge gate for ${memberKey} ${record.result}${record.failedCommand ? ` on ${record.failedCommand}` : ''}`,
      false
    )
  }
}
