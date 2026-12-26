import {
  LOOP_RACE_CHANNELS,
  LoopAnswerRaceParamsSchema,
  LoopRacesParamsSchema,
  LoopStartRaceParamsSchema
} from '../../../../../shared/fork-loops/loop-race-api'
import { loopCallerOf } from '../../../../fork-loops/loop-caller'
import { defineMethod } from '../../core'
import { requireAdaptiveLoopOperation } from './service-binding'

/** Racing approaches for a loop, and answering a race that waits for a person. */
export const LOOP_RACE_METHODS = [
  defineMethod({
    name: LOOP_RACE_CHANNELS.races,
    permission: 'workspace',
    params: LoopRacesParamsSchema,
    handler: ({ loopId, limit }, { runtime }) =>
      requireAdaptiveLoopOperation(runtime, 'races')(loopId, limit)
  }),
  defineMethod({
    name: LOOP_RACE_CHANNELS.startRace,
    permission: 'workspace',
    params: LoopStartRaceParamsSchema,
    handler: (params, context) =>
      requireAdaptiveLoopOperation(context.runtime, 'startRace')(params, loopCallerOf(context))
  }),
  defineMethod({
    name: LOOP_RACE_CHANNELS.answerRace,
    permission: 'workspace',
    params: LoopAnswerRaceParamsSchema,
    handler: (params, context) =>
      requireAdaptiveLoopOperation(context.runtime, 'answerRace')(params, loopCallerOf(context))
  })
]
