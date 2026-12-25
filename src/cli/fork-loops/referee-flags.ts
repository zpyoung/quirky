import {
  LOOP_REFEREE_VERSION,
  LoopRefereeModeSchema,
  type LoopRefereeConfig
} from '../../shared/fork-loops/loop-referee'
import { getOptionalStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { requireLoopSettingSupport } from './loop-setting-support'

export const LOOP_REFEREE_FLAGS = ['referee']
export const LOOP_REFEREE_EDIT_FLAGS = ['no-referee']

/** The progress advice the flags ask for: null turns it off, undefined leaves it alone. */
export function readRefereeFlags(
  flags: Map<string, string | boolean>,
  capabilities: readonly string[],
  current?: LoopRefereeConfig
): LoopRefereeConfig | null | undefined {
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
  requireLoopSettingSupport({ referee: null }, capabilities)
  return mode.success ? { ...current, version: LOOP_REFEREE_VERSION, mode: mode.data } : null
}
