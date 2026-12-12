import { finishStageGatePassed } from './pipeline-advance-ops'
import { emitSignal } from './pipeline-context'
import { findUnsettledStageDecision } from './pipeline-stage-helpers'
import { readPassView, type PassEnv } from './task-graph-engine'
import { runGateRecord, selectCommands, unique } from './task-graph-merge'
import { listWorkItems, openCheckpoints, requireDraftStageState } from './task-graph-model'
import { allTasksDone, memberSettled } from './task-graph-readiness'

/**
 * Once every non-dropped task is done and nothing is open, runs the final gate per git member
 * (build, every task's acceptance, the targeted selection since stage start, then the full suite)
 * and passes the stage with the task contracts as its handoff output.
 */
export async function finalGateStep(env: PassEnv): Promise<void> {
  const view = readPassView(env)
  if (!view) {
    return
  }
  const { graph, config, stage, state } = view
  const unsettledWork = listWorkItems(graph).some(
    (item) =>
      item.record.status === 'running' ||
      (item.record.status === 'accepted' && item.record.degraded === null)
  )
  if (
    graph.mainTreePaused ||
    unsettledWork ||
    !allTasksDone(graph) ||
    openCheckpoints(graph).length > 0
  ) {
    return
  }
  const liveTasks = graph.tasks.filter((task) => graph.records[task.id]?.status !== 'dropped')
  for (const memberKey of unique(liveTasks.map((task) => task.memberKey))) {
    const target = env.targets.get(memberKey)
    if (target?.kind !== 'git') {
      continue
    }
    const head = graph.integrationHeadByMember[memberKey]
    if (!head || !memberSettled(graph, memberKey)) {
      return
    }
    const prior = graph.gates.findLast(
      (gate) => gate.kind === 'final' && gate.memberKey === memberKey && gate.head === head
    )
    if (prior?.result === 'passed') {
      continue
    }
    if (prior?.result === 'failed') {
      return
    }
    const tasks = liveTasks.filter((task) => task.memberKey === memberKey)
    const owned = unique(tasks.flatMap((task) => task.scopeFiles))
    const base = state.startingCommitByMember[memberKey] ?? head
    const changedPaths = await env.engine
      .changedBetween(target.path, base, head, owned)
      .catch(() => null)
    // an unreadable diff must not select as "nothing changed": run the whole configured gate
    const selection =
      changedPaths === null
        ? {
            commands: unique([
              ...(config.gate.build ? [config.gate.build] : []),
              ...tasks.flatMap((task) => task.acceptance)
            ])
          }
        : await selectCommands(env, target.path, {
            build: config.gate.build,
            targetedTest: config.gate.targetedTest,
            testGlob: config.gate.testGlob,
            acceptance: tasks.map((task) => task.acceptance),
            ownedScope: owned,
            changedPaths
          })
    const full = config.gate.fullSuite
    const commands =
      full.command && !selection.commands.includes(full.command)
        ? [...selection.commands, full.command]
        : selection.commands
    const record = await runGateRecord(
      env,
      memberKey,
      target,
      { kind: 'final', base, head, commands },
      { ci: full.ci, timeoutSeconds: full.timeoutSeconds }
    )
    if (!record) {
      return
    }
    emitSignal(
      env.ctx,
      env.wsId,
      'stage-merge-gate',
      `${env.stageId}:${record.id}`,
      `Final gate for ${memberKey} ${record.result}${record.failedCommand ? ` on ${record.failedCommand}` : ''}`,
      false
    )
    if (record.result !== 'passed') {
      return
    }
  }

  const fresh = readPassView(env)
  if (
    !fresh ||
    fresh.state.status === 'passed' ||
    fresh.state.status === 'waiting-on-you' ||
    findUnsettledStageDecision(fresh.workstream, fresh.run.id, stage.id, 'handoff-approval')
  ) {
    return
  }
  const unaudited = liveTasks.filter((task) => graph.records[task.id]?.degraded === 'remote-serial')
  await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
    const { outputs } = requireDraftStageState(draft, env.runId, env.stageId)
    outputs.taskContracts = JSON.stringify(graph.tasks)
    if (unaudited.length > 0) {
      outputs.unauditedRemoteTasks = `Unaudited, not merged or gated by Quirky: ${unaudited.map((task) => task.id).join(', ')} ran serially under the orchestrator on remote members${unaudited.length === liveTasks.length ? '; no final gate ran' : ''}.`
    }
  })
  await finishStageGatePassed(env.ctx, env.wsId, stage)
}
