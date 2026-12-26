import { LOOP_UNAVAILABLE_ACTION_TEXT } from '../../shared/fork-loops/loop-action-availability'
import type { HandlerContext } from '../dispatch'
import { getOptionalNonNegativeIntegerFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'

/** The revision a person read with `loop show`. A host that wouldn't check it is never asked. */
export function readRevisionFlag(
  flags: HandlerContext['flags'],
  capabilities: readonly string[],
  capability: string
): number | undefined {
  const revision = getOptionalNonNegativeIntegerFlag(flags, 'revision')
  if (revision !== undefined && !capabilities.includes(capability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      LOOP_UNAVAILABLE_ACTION_TEXT['host-too-old']
    )
  }
  return revision
}

export function loopChangedError(error: unknown, loopId: string, done: string): unknown {
  return error instanceof RuntimeClientError && error.code === 'loop_changed'
    ? new RuntimeClientError(
        error.code,
        `The loop changed meanwhile, so it was not ${done}. Look at it again with: quirky loop show ${loopId}`
      )
    : error
}
