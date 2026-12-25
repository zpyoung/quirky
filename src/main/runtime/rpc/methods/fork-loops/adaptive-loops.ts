import {
  ADAPTIVE_LOOP_CHANNELS,
  LoopAcceptUnmeasuredParamsSchema,
  LoopAttemptsParamsSchema,
  LoopBudgetParamsSchema,
  LoopDecideParamsSchema,
  LoopDraftObjectiveParamsSchema
} from '../../../../../shared/fork-loops/adaptive-loop-api'
import { isTuiAgent } from '../../../../../shared/tui-agent-config'
import { loopCallerOf } from '../../../../fork-loops/loop-caller'
import { defineMethod, InvalidArgumentError } from '../../core'
import { requireAdaptiveLoopOperation } from './service-binding'

/** What adaptive loops add beside `LOOPS_METHODS`. Each needs its own capability. */
export const ADAPTIVE_LOOPS_METHODS = [
  defineMethod({
    name: ADAPTIVE_LOOP_CHANNELS.budget,
    permission: 'workspace',
    params: LoopBudgetParamsSchema,
    handler: ({ loopId }, { runtime }) => requireAdaptiveLoopOperation(runtime, 'budget')(loopId)
  }),
  defineMethod({
    name: ADAPTIVE_LOOP_CHANNELS.acceptUnmeasured,
    permission: 'workspace',
    params: LoopAcceptUnmeasuredParamsSchema,
    handler: (params, context) =>
      requireAdaptiveLoopOperation(context.runtime, 'acceptUnmeasured')(
        params,
        loopCallerOf(context)
      )
  }),
  defineMethod({
    name: ADAPTIVE_LOOP_CHANNELS.attempts,
    permission: 'workspace',
    params: LoopAttemptsParamsSchema,
    handler: ({ loopId, limit }, { runtime }) =>
      requireAdaptiveLoopOperation(runtime, 'attempts')(loopId, limit)
  }),
  defineMethod({
    name: ADAPTIVE_LOOP_CHANNELS.decide,
    permission: 'workspace',
    params: LoopDecideParamsSchema,
    handler: (params, context) =>
      requireAdaptiveLoopOperation(context.runtime, 'decide')(params, loopCallerOf(context))
  }),
  defineMethod({
    name: ADAPTIVE_LOOP_CHANNELS.draftObjective,
    permission: 'workspace',
    params: LoopDraftObjectiveParamsSchema,
    handler: ({ agent, ...params }, { runtime }) => {
      if (!isTuiAgent(agent)) {
        throw new InvalidArgumentError('Unsupported loop agent')
      }
      return requireAdaptiveLoopOperation(runtime, 'draftObjective')({ ...params, agent })
    }
  })
]
