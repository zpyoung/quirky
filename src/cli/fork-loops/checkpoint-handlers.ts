import {
  LOOP_CHECKPOINT_CHANNELS,
  type LoopCheckpointResults
} from '../../shared/fork-loops/loop-checkpoint-api'
import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import {
  LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY,
  LOOPS_TRADEOFFS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type { CommandHandler, HandlerContext } from '../dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../flags'
import { printResult } from '../format'
import type { RuntimeRpcSuccess } from '../runtime-client'
import { RuntimeClientError } from '../runtime/types'
import {
  formatCheckpointExport,
  formatCheckpointList,
  formatRestorePreview,
  formatRestoreRecord
} from './checkpoint-format'
import { formatChoice, formatResultComparison } from './comparison-format'
import { getBooleanFlag } from './handlers'

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

async function requireCapability(
  context: HandlerContext,
  capability: string,
  missing: string
): Promise<void> {
  const status = await context.client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(capability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `The running Quirky runtime ${missing}. Update or restart Quirky and try again.`
    )
  }
}

const requireCheckpointsCapability = (context: HandlerContext): Promise<void> =>
  requireCapability(context, LOOPS_CHECKPOINTS_RUNTIME_CAPABILITY, 'does not keep loop checkpoints')

export const LOOP_CHECKPOINT_HANDLERS: Record<string, CommandHandler> = {
  'loop checkpoints': async (context) => {
    const { client, flags, json } = context
    await requireCheckpointsCapability(context)
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const response = await client.call<LoopCheckpointResults['list']>(
      LOOP_CHECKPOINT_CHANNELS.list,
      { loopId }
    )
    const { comparison } = response.result
    // the goal names what the comparison only knows by id
    const adaptive =
      comparison && !json
        ? (await client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })).result.config.adaptive
        : undefined
    printResult(response, json, (list) =>
      comparison && adaptive
        ? [
            formatCheckpointList(list),
            '',
            formatResultComparison(comparison, list, { loopId, adaptive })
          ].join('\n')
        : formatCheckpointList(list)
    )
  },
  'loop choose': async (context) => {
    const { client, flags, json } = context
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const checkpoint = getOptionalPositiveIntegerFlag(flags, 'checkpoint')
    const clears = getBooleanFlag(flags, 'clear') === true
    if (clears === (checkpoint !== undefined)) {
      throw invalid(
        'Name the checkpoint number that `quirky loop checkpoints` lists, or pass --clear'
      )
    }
    await requireCapability(
      context,
      LOOPS_TRADEOFFS_RUNTIME_CAPABILITY,
      "can't compare results on several numbers"
    )
    const choice = checkpoint ?? null
    const chosen = await client.call<LoopCheckpointResults['choose']>(
      LOOP_CHECKPOINT_CHANNELS.choose,
      { loopId, checkpoint: choice }
    )
    printResult(chosen, json, (list) => formatChoice(choice, list))
  },
  'loop restore': async (context) => {
    const { client, flags, json } = context
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const checkpoint = getOptionalPositiveIntegerFlag(flags, 'checkpoint')
    if (checkpoint === undefined) {
      throw invalid('Name the checkpoint number that `quirky loop checkpoints` lists')
    }
    const token = getOptionalStringFlag(flags, 'apply')
    const named = getRepeatedStringFlag(flags, 'path')
    const owned = getBooleanFlag(flags, 'owned') === true
    const includeNotOwned = getBooleanFlag(flags, 'include-not-owned') === true
    const copyOut = getBooleanFlag(flags, 'export') === true
    if (token === undefined && (named.length > 0 || owned || includeNotOwned)) {
      throw invalid('--path, --owned and --include-not-owned need --apply <token> from a preview')
    }
    if (token !== undefined && copyOut) {
      throw invalid('--export cannot be combined with --apply')
    }
    if (token !== undefined && owned === named.length > 0) {
      throw invalid('--apply needs either --path <file> or --owned')
    }
    await requireCheckpointsCapability(context)

    const target = { loopId, checkpoint }
    if (copyOut) {
      const copied = await client.call<LoopCheckpointResults['export']>(
        LOOP_CHECKPOINT_CHANNELS.export,
        target
      )
      printResult(copied, json, formatCheckpointExport)
      return
    }
    if (token !== undefined && !owned) {
      const applied = await client.call<LoopCheckpointResults['apply']>(
        LOOP_CHECKPOINT_CHANNELS.apply,
        { ...target, token, paths: named, ...(includeNotOwned ? { includeNotOwned } : {}) }
      )
      reportRestore(applied, json)
      return
    }
    const preview = await client.call<LoopCheckpointResults['preview']>(
      LOOP_CHECKPOINT_CHANNELS.preview,
      target
    )
    if (token === undefined) {
      printResult(preview, json, formatRestorePreview)
      return
    }
    const paths = preview.result.files
      .filter(({ state }) => state === 'ready')
      .map(({ path }) => path)
    if (paths.length === 0) {
      throw invalid('The loop alone changed none of the files that differ; name them with --path')
    }
    const applied = await client.call<LoopCheckpointResults['apply']>(
      LOOP_CHECKPOINT_CHANNELS.apply,
      { ...target, token, paths }
    )
    reportRestore(applied, json)
  },
  'loop keep': async (context) => {
    await requireCheckpointsCapability(context)
    const kept = await context.client.call<LoopCheckpointResults['keepCurrent']>(
      LOOP_CHECKPOINT_CHANNELS.keepCurrent,
      { loopId: getRequiredStringFlag(context.flags, 'loop-id') }
    )
    printResult(kept, context.json, () => 'Kept the current files.')
  },
  'loop effect': async (context) => {
    await requireCheckpointsCapability(context)
    const recorded = await context.client.call<LoopCheckpointResults['recordEffect']>(
      LOOP_CHECKPOINT_CHANNELS.recordEffect,
      {
        loopId: getRequiredStringFlag(context.flags, 'loop-id'),
        description: getRequiredStringFlag(context.flags, 'description')
      }
    )
    printResult(recorded, context.json, (effect) => `Recorded effect ${effect.seq}.`)
  }
}

/** A refused restore answers normally, so a script needs the exit code to tell it from a done one. */
function reportRestore(
  response: RuntimeRpcSuccess<LoopCheckpointResults['apply']>,
  json: boolean
): void {
  printResult(response, json, formatRestoreRecord)
  if (response.result.state !== 'applied') {
    process.exitCode = 1
  }
}
