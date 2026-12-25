import { LOOP_CHECKPOINT_CHANNELS } from '../../../../../shared/fork-loops/loop-checkpoint-api'
import { loopCallerOf } from '../../../../fork-loops/loop-caller'
import { defineMethod } from '../../core'
import {
  LoopApplyRestoreParamsSchema,
  LoopChooseCheckpointParamsSchema,
  LoopExportCheckpointParamsSchema,
  LoopPreviewRestoreParamsSchema,
  LoopRecordEffectParamsSchema
} from './loop-checkpoint-schemas'
import { LoopTargetParamsSchema } from './loops-schemas'
import { requireLoopService } from './service-binding'

/** Comparing a loop's checkpoints and going back to one, on hosts that keep them. */
export const LOOP_CHECKPOINT_METHODS = [
  defineMethod({
    name: LOOP_CHECKPOINT_CHANNELS.list,
    permission: 'workspace',
    params: LoopTargetParamsSchema,
    handler: ({ loopId }, { runtime }) => requireLoopService(runtime).checkpoints().list(loopId)
  }),
  defineMethod({
    name: LOOP_CHECKPOINT_CHANNELS.choose,
    permission: 'workspace',
    params: LoopChooseCheckpointParamsSchema,
    handler: ({ loopId, checkpoint }, context) =>
      requireLoopService(context.runtime)
        .checkpoints()
        .choose(loopId, checkpoint, loopCallerOf(context))
  }),
  defineMethod({
    name: LOOP_CHECKPOINT_CHANNELS.preview,
    permission: 'workspace',
    params: LoopPreviewRestoreParamsSchema,
    handler: ({ loopId, checkpoint }, { runtime }) =>
      requireLoopService(runtime).checkpoints().preview(loopId, checkpoint)
  }),
  defineMethod({
    name: LOOP_CHECKPOINT_CHANNELS.apply,
    permission: 'workspace',
    params: LoopApplyRestoreParamsSchema,
    handler: ({ loopId, ...selection }, context) =>
      requireLoopService(context.runtime)
        .checkpoints()
        .apply(loopId, selection, loopCallerOf(context))
  }),
  defineMethod({
    name: LOOP_CHECKPOINT_CHANNELS.export,
    permission: 'workspace',
    params: LoopExportCheckpointParamsSchema,
    handler: ({ loopId, checkpoint }, { runtime }) =>
      requireLoopService(runtime).checkpoints().export(loopId, checkpoint)
  }),
  defineMethod({
    name: LOOP_CHECKPOINT_CHANNELS.keepCurrent,
    permission: 'workspace',
    params: LoopTargetParamsSchema,
    handler: ({ loopId }, context) =>
      requireLoopService(context.runtime).checkpoints().keepCurrent(loopId, loopCallerOf(context))
  }),
  defineMethod({
    name: LOOP_CHECKPOINT_CHANNELS.recordEffect,
    permission: 'workspace',
    params: LoopRecordEffectParamsSchema,
    handler: ({ loopId, description }, context) =>
      requireLoopService(context.runtime)
        .checkpoints()
        .recordEffect(loopId, description, loopCallerOf(context))
  })
]
