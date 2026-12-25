import { LOOPS_HANDOFF_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import {
  LOOP_CHECKPOINT_CHANNELS,
  type LoopCheckpointResults
} from '../../shared/fork-loops/loop-checkpoint-api'
import {
  handoffArtifacts,
  LOOP_HANDOFF_VERSION,
  LoopHandoffConfigSchema,
  LoopHandoffPolicySchema,
  type LoopHandoffConfig
} from '../../shared/fork-loops/loop-handoff'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type { HandlerContext } from '../dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag
} from '../flags'
import { RuntimeClientError } from '../runtime/types'

export const LOOP_HANDOFF_FLAGS = ['handoff', 'handoff-file']
export const LOOP_HANDOFF_EDIT_FLAGS = ['handoff-checkpoint', 'no-handoff']

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

async function requireHandoffCapability(context: HandlerContext): Promise<void> {
  const status = await context.client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(LOOPS_HANDOFF_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'The running Quirky runtime does not support loop handoff policies. Update or restart Quirky and try again.'
    )
  }
}

async function namedCheckpoint(
  context: HandlerContext,
  loopId: string,
  seq: number
): Promise<LoopHandoffConfig['checkpoint']> {
  const { result } = await context.client.call<LoopCheckpointResults['list']>(
    LOOP_CHECKPOINT_CHANNELS.list,
    { loopId }
  )
  const found = result.checkpoints.find(({ reference }) => reference.checkpoint === seq)
  if (!found || found.withdrawnReason !== null) {
    throw invalid(`Checkpoint ${seq} is not one that \`quirky loop checkpoints\` lists as current`)
  }
  return found.reference
}

/** The handoff settings the flags ask for: null turns them off, undefined leaves them alone. */
export async function readHandoffFlags(
  context: HandlerContext,
  edited: { loopId: string; current: LoopHandoffConfig | undefined } | null
): Promise<LoopHandoffConfig | null | undefined> {
  const { flags } = context
  const policy = getOptionalStringFlag(flags, 'handoff')
  const files = getRepeatedStringFlag(flags, 'handoff-file')
  const checkpoint = getOptionalPositiveIntegerFlag(flags, 'handoff-checkpoint')
  const touched = policy !== undefined || files.length > 0 || checkpoint !== undefined
  const off = flags.get('no-handoff')
  if (off === true || off === 'true') {
    if (touched) {
      throw invalid('--no-handoff cannot be combined with the other --handoff flags')
    }
    await requireHandoffCapability(context)
    return null
  }
  if (flags.has('session') && (touched || edited?.current)) {
    throw invalid(
      '--handoff decides when a new session starts, in place of --session; leave --session out, or pass --no-handoff in an edit'
    )
  }
  if (!touched) {
    return undefined
  }
  if (policy !== undefined && !LoopHandoffPolicySchema.safeParse(policy).success) {
    throw invalid(`--handoff must be one of: ${LoopHandoffPolicySchema.options.join(', ')}`)
  }
  if (policy === undefined && !edited?.current) {
    throw invalid('--handoff-file and --handoff-checkpoint need --handoff <policy>')
  }
  await requireHandoffCapability(context)
  const parsed = LoopHandoffConfigSchema.safeParse({
    ...edited?.current,
    version: LOOP_HANDOFF_VERSION,
    ...(policy === undefined ? {} : { policy }),
    ...(files.length === 0 ? {} : { artifacts: handoffArtifacts(files, edited?.current) }),
    ...(checkpoint === undefined || !edited
      ? {}
      : { checkpoint: await namedCheckpoint(context, edited.loopId, checkpoint) })
  })
  if (!parsed.success) {
    throw invalid(`--handoff-file: ${parsed.error.issues[0]?.message ?? 'invalid path'}`)
  }
  return parsed.data
}
