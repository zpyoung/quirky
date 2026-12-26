import { LOOPS_CHANNELS } from '../../../../../shared/fork-loops/api'
import type { LoopEditPatch } from '../../../../../shared/fork-loops/loop-types'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import { LoopStoreError } from '../../../../fork-loops/loop-database'
import {
  assertRpcLaunchPermissionMode,
  isPairedLaunchCaller
} from '../../agent-launch-permission-admission'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import {
  LoopBindTabParamsSchema,
  LoopCreateParamsSchema,
  LoopEditParamsSchema,
  LoopIterationsParamsSchema,
  LoopListParamsSchema,
  LoopPauseParamsSchema,
  LoopQueueParamsSchema,
  LoopResumeParamsSchema,
  LoopSteerParamsSchema,
  LoopStopParamsSchema,
  LoopTargetParamsSchema
} from './loops-schemas'
import { loopCallerFor, requireLoopService, requireLoopStartDrafts } from './service-binding'

/** Holds every agent that could take over the loop to the rule for the one that starts it. */
function assertPoolPermissionModes(
  context: RpcContext,
  { agents }: Pick<LoopEditPatch, 'agents'>
): void {
  for (const { permissionMode } of agents?.pool ?? []) {
    assertRpcLaunchPermissionMode(context, permissionMode)
  }
}

/**
 * RPC surface of the loop service. Handlers rethrow the service's `LoopStoreError` untouched so
 * its `LoopErrorCode` stays on the thrown error.
 */
export const LOOPS_METHODS = [
  defineMethod({
    name: LOOPS_CHANNELS.create,
    permission: 'workspace',
    params: LoopCreateParamsSchema,
    handler: ({ operationId, ...params }, context) => {
      const { agent } = params
      if (!isTuiAgent(agent)) {
        throw new InvalidArgumentError('Unsupported loop agent')
      }
      assertRpcLaunchPermissionMode(context, params.launchOverrides?.optionValues?.permissionMode)
      assertPoolPermissionModes(context, params.config)
      const input = { ...params, agent }
      return operationId === undefined
        ? requireLoopService(context.runtime).create(input)
        : requireLoopStartDrafts(context.runtime).create(
            input,
            operationId,
            isPairedLaunchCaller(context)
          )
    }
  }),
  defineMethod({
    name: LOOPS_CHANNELS.list,
    permission: 'workspace',
    params: LoopListParamsSchema,
    handler: (params, { runtime }) => requireLoopService(runtime).list(params)
  }),
  defineMethod({
    name: LOOPS_CHANNELS.get,
    permission: 'workspace',
    params: LoopTargetParamsSchema,
    handler: ({ loopId }, { runtime }) => {
      const snapshot = requireLoopService(runtime).get(loopId)
      if (!snapshot) {
        throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
      }
      return snapshot
    }
  }),
  defineMethod({
    name: LOOPS_CHANNELS.pause,
    permission: 'workspace',
    params: LoopPauseParamsSchema,
    handler: ({ loopId, mode }, { runtime }) => requireLoopService(runtime).pause(loopId, mode)
  }),
  defineMethod({
    name: LOOPS_CHANNELS.resume,
    permission: 'workspace',
    params: LoopResumeParamsSchema,
    handler: ({ loopId, addIterations, expectedRevision }, context) =>
      requireLoopService(context.runtime).resume(
        loopId,
        {
          ...(addIterations === undefined ? {} : { addIterations }),
          ...(expectedRevision === undefined ? {} : { expectedRevision })
        },
        loopCallerFor(context)
      )
  }),
  defineMethod({
    name: LOOPS_CHANNELS.stop,
    permission: 'workspace',
    params: LoopStopParamsSchema,
    handler: ({ loopId, mode, expectedRevision }, { runtime }) =>
      requireLoopService(runtime).stop(
        loopId,
        mode,
        ...(expectedRevision === undefined ? [] : [{ expectedRevision }])
      )
  }),
  defineMethod({
    name: LOOPS_CHANNELS.steer,
    permission: 'workspace',
    params: LoopSteerParamsSchema,
    handler: ({ loopId, text }, { runtime }) => requireLoopService(runtime).steer(loopId, text)
  }),
  defineMethod({
    name: LOOPS_CHANNELS.edit,
    permission: 'workspace',
    params: LoopEditParamsSchema,
    handler: ({ loopId, patch, expectedRevision }, context) => {
      assertPoolPermissionModes(context, patch)
      return requireLoopService(context.runtime).edit(
        loopId,
        patch,
        expectedRevision === undefined ? {} : { expectedRevision },
        loopCallerFor(context)
      )
    }
  }),
  defineMethod({
    name: LOOPS_CHANNELS.queue,
    permission: 'workspace',
    params: LoopQueueParamsSchema,
    handler: ({ loopId, op }, context) =>
      requireLoopService(context.runtime).queue(loopId, op, loopCallerFor(context))
  }),
  defineMethod({
    name: LOOPS_CHANNELS.bindTab,
    permission: 'workspace',
    params: LoopBindTabParamsSchema,
    handler: ({ loopId, tabId, paneKey }, { runtime }) =>
      requireLoopService(runtime).bindTab(loopId, { tabId, paneKey })
  }),
  defineMethod({
    name: LOOPS_CHANNELS.detach,
    permission: 'workspace',
    params: LoopTargetParamsSchema,
    handler: ({ loopId }, { runtime }) => requireLoopService(runtime).detach(loopId)
  }),
  defineMethod({
    name: LOOPS_CHANNELS.openTab,
    permission: 'workspace',
    params: LoopTargetParamsSchema,
    handler: ({ loopId }, { runtime }) => requireLoopService(runtime).openTab(loopId)
  }),
  defineMethod({
    name: LOOPS_CHANNELS.iterations,
    permission: 'workspace',
    params: LoopIterationsParamsSchema,
    handler: ({ loopId, limit }, context) =>
      requireLoopService(context.runtime).listIterations(
        loopId,
        limit === undefined ? {} : { limit },
        loopCallerFor(context)
      )
  })
]
