import { LOOPS_REFEREE_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import {
  LOOP_REFEREE_VERSION,
  LoopRefereeModeSchema,
  type LoopRefereeConfig
} from '../../shared/fork-loops/loop-referee'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type { HandlerContext } from '../dispatch'
import { getOptionalStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'

export const LOOP_REFEREE_FLAGS = ['referee', 'no-referee']

/** The progress advice the flags ask for: null turns it off, undefined leaves it alone. */
export async function readRefereeFlags(
  { flags, client }: HandlerContext,
  current: LoopRefereeConfig | undefined
): Promise<LoopRefereeConfig | null | undefined> {
  const requested = getOptionalStringFlag(flags, 'referee')
  const off = flags.get('no-referee')
  const turnOff = off === true || off === 'true'
  if (requested === undefined && !turnOff) {
    return undefined
  }
  if (requested !== undefined && turnOff) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--no-referee cannot be combined with --referee'
    )
  }
  const mode = LoopRefereeModeSchema.safeParse(requested)
  if (!turnOff && !mode.success) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--referee must be one of: ${LoopRefereeModeSchema.options.join(', ')}`
    )
  }
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(LOOPS_REFEREE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'The running Quirky runtime does not support progress advice for loops. Update or restart Quirky and try again.'
    )
  }
  return mode.success ? { ...current, version: LOOP_REFEREE_VERSION, mode: mode.data } : null
}
