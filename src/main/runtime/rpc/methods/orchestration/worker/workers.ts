import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { assertWorkstreamWorkerCapacity } from '../../../../orchestration/db/dispatch-depth'
import { workstreamError } from '../../../../../fork-workstreams/workstream-escalation-port'
import { getWorkstreamWorkerHooks } from '../../../../orchestration/workstream-worker-hooks'
import { defineMethod } from '../../../core'
import { startFederatedWorker } from '../federation/federated-worker-start'
import { startLocalWorker } from './local-worker-start'
import { decideWorkerStartMode } from '../../orchestration-worker-start-mode'
import { resolveHostChatStart } from '../../agent-launch-chat-engine'
import { isChatProviderAgent } from '../../../../../../shared/chat-provider'
import { resolveOrchestrationCaller } from '../runs/run-scope'
import { assertHelperStartScope, resolveWorkerStartRun } from './worker-start-authority'
import { WorkerStartParams } from '../../../../../../shared/rpc-contract/orchestration-worker-start-params'
import {
  isWorkerStartTimeoutWithinTimerLimit,
  resolveWorkerStartReadinessTimeoutMs
} from '../../../../../../shared/orchestration-timing-budgets'
import { assertWorkerStartTaskSpecWithinPromptBudget } from './worker-start-prompt-budget'
import { QUIRKY_SESSION_ADDRESS_PREFIX } from '../../../../../../shared/quirky-session-address'
import { ORCHESTRATION_SESSION_CALLER_ERROR_CODES as SESSION_CODES } from '../../../../../../shared/orchestration-session-caller-codes'
import { parseTaskDeps } from './task-deps-argument'
import { withWorkerStartNext } from '../receipt-next'
import { recordedWorkerLaunch } from './worker-launch-preferences'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../../shared/orchestration-task-display'

/** Starts an engine-less chat worker on the engine and model New chats start on; an explicit model wins. */
function resolveEngineLessChat<T extends { agent?: string; model?: string }>(
  requested: T,
  runtime: Parameters<typeof resolveHostChatStart>[0]
): T {
  if (!isChatProviderAgent(requested.agent)) {
    return requested
  }
  const { engine, model } = resolveHostChatStart(runtime)
  return { ...requested, agent: engine, ...(model && !requested.model ? { model } : {}) }
}

export const ORCHESTRATION_WORKER_START_METHODS = [
  defineMethod({
    name: 'orchestration.workerStart',
    permission: 'workspace',
    params: WorkerStartParams,
    handler: async (
      requested,
      { runtime, orchestrationMutation, orchestrationCompatibilityEvidence, orchestrationCaller }
    ) => {
      const db = runtime.getOrchestrationDb()
      const prior = requested.retryOf ? db.getWorkerDispatch(requested.retryOf) : null
      const priorContext = requested.retryOf ? db.getDispatchContextById(requested.retryOf) : null
      const launch =
        prior && priorContext?.task_id === requested.task && !requested.terminal
          ? recordedWorkerLaunch(prior)
          : undefined
      const inheritPreferences = launch && (!requested.agent || requested.agent === launch.agent)
      const params = resolveEngineLessChat(
        {
          ...requested,
          agent: requested.agent ?? launch?.agent ?? undefined,
          surface:
            requested.surface ?? (!requested.agent && launch?.structured ? 'chat' : undefined),
          model: requested.model ?? (inheritPreferences ? (launch.model ?? undefined) : undefined),
          effort:
            requested.effort ?? (inheritPreferences ? (launch.effort ?? undefined) : undefined)
        },
        runtime
      )
      if (!isWorkerStartTimeoutWithinTimerLimit(params.timeoutMs)) {
        throw new OrchestrationError(
          'invalid_argument',
          '--timeout-ms is too large for worker-start transport grace; the derived timeout must fit within the timer limit.'
        )
      }
      const readinessTimeoutMs = resolveWorkerStartReadinessTimeoutMs(params.timeoutMs)
      const coordinator = resolveOrchestrationCaller(runtime, {
        callerTerminalHandle: params.from,
        callerEvidence: orchestrationCompatibilityEvidence,
        callerSession: orchestrationCaller
      })
      const taskDeps = parseTaskDeps(params.deps)
      const { run, bindRun, helperCreator } = resolveWorkerStartRun(runtime, {
        coordinator,
        from: params.from,
        callerSession: orchestrationCaller,
        runId: params.run,
        objective: params.spec
          ? buildOrchestrationTaskDisplayMetadata({
              spec: params.spec,
              taskTitle: params.taskTitle
            }).taskTitle
          : undefined,
        taskReferences: [...(params.parent ? [params.parent] : []), ...(taskDeps ?? [])]
      })
      const hooks = getWorkstreamWorkerHooks()
      const callerIsLiaison = orchestrationCaller
        ? hooks.workstreamForOrchestratorSession(orchestrationCaller.sessionId)?.role === 'liaison'
        : false
      if (callerIsLiaison || (run && hooks.isLiaisonRun?.(run.id))) {
        throw workstreamError(
          'liaison_cannot_start_workers',
          'A liaison cannot start workers. Send the request to the orchestrator with `quirky workstream directive`. No effects were applied.',
          { effectsApplied: false }
        )
      }
      const existingTask = params.task ? db.getTask(params.task) : undefined
      if (params.task && (!existingTask || existingTask.run_id !== run?.id)) {
        throw new OrchestrationError(
          'task_not_found',
          `Task ${params.task} was not found in Run ${run?.id ?? params.run ?? '(unbound)'}.`
        )
      }
      if (helperCreator) {
        assertHelperStartScope(db, helperCreator, { task: existingTask, params })
      }
      if (run) {
        assertWorkstreamWorkerCapacity(db, run.id, { helper: helperCreator !== undefined })
      }
      await assertWorkerStartTaskSpecWithinPromptBudget(params.spec ?? existingTask!.spec)
      const mode = decideWorkerStartMode({ params })
      if (params.on && params.terminal?.startsWith(QUIRKY_SESSION_ADDRESS_PREFIX)) {
        // Refused here, before any remote call: an Quirky session ID names a chat only on its own host.
        throw new OrchestrationError(
          SESSION_CODES.hostBoundary,
          `${params.terminal} names a chat by its Quirky session ID, which identifies it only on the host that runs it. Run worker-start on that host. No effects were applied.`,
          { effectsApplied: false }
        )
      }
      if (params.on) {
        if (params.keepOpen) {
          throw new OrchestrationError(
            'capability_unsupported',
            'This federated worker-start cannot set Keep open atomically. Start the worker on its owning host.',
            { effectsApplied: false }
          )
        }
        // A remote worker is always a terminal agent; the mode receipt rides along.
        const receipt = await startFederatedWorker({
          params,
          runtime,
          db,
          runId: run?.id ?? (() => bindRun().id),
          task: existingTask,
          orchestrationMutation,
          callerSession: orchestrationCaller
        })
        return receipt && typeof receipt === 'object' ? { ...receipt, mode } : receipt
      }
      const receipt = await startLocalWorker({
        params: { ...params, timeoutMs: readinessTimeoutMs },
        runtime,
        db,
        run: run ?? bindRun,
        coordinator,
        callerSession: orchestrationCaller,
        existingTask,
        orchestrationMutation,
        mode,
        helperCreator
      })
      return withWorkerStartNext(receipt)
    }
  })
]
