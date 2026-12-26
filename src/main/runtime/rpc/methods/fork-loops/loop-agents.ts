import {
  LOOP_AGENT_CHANNELS,
  LoopAgentsParamsSchema,
  LoopDismissFindingParamsSchema
} from '../../../../../shared/fork-loops/loop-agent-api'
import { loopCallerOf } from '../../../../fork-loops/loop-caller'
import { defineMethod } from '../../core'
import { requireAdaptiveLoopOperation } from './service-binding'

/** Who works on a loop and why, and what its critic found. */
export const LOOP_AGENT_METHODS = [
  defineMethod({
    name: LOOP_AGENT_CHANNELS.agents,
    permission: 'workspace',
    params: LoopAgentsParamsSchema,
    handler: ({ loopId }, { runtime }) => requireAdaptiveLoopOperation(runtime, 'agents')(loopId)
  }),
  defineMethod({
    name: LOOP_AGENT_CHANNELS.dismissFinding,
    permission: 'workspace',
    params: LoopDismissFindingParamsSchema,
    handler: (params, context) =>
      requireAdaptiveLoopOperation(context.runtime, 'dismissFinding')(params, loopCallerOf(context))
  })
]
