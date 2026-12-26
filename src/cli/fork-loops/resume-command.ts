import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import {
  LOOPS_DECISIONS_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { CommandHandler } from '../dispatch'
import { getOptionalPositiveIntegerFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { formatLoopChange } from './format'
import { requireLoopCapability } from './loop-host-capability'
import { loopChangedError, readRevisionFlag } from './revision-flag'

const NO_LOOPS =
  'The running Quirky runtime does not support loops. Update or restart Quirky and try again.'

export const LOOP_RESUME_HANDLERS: Record<string, CommandHandler> = {
  'loop resume': async (context) => {
    const { client, flags, json } = context
    const capabilities = await requireLoopCapability(context, LOOPS_RUNTIME_CAPABILITY, NO_LOOPS)
    const addIterations = getOptionalPositiveIntegerFlag(flags, 'add-iterations')
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const expectedRevision =
      readRevisionFlag(flags, capabilities, LOOPS_DECISIONS_RUNTIME_CAPABILITY) ??
      (capabilities.includes(LOOPS_DECISIONS_RUNTIME_CAPABILITY)
        ? (await client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })).result.revisions?.action
        : undefined)
    const response = await client
      .call<LoopSnapshot>(LOOPS_CHANNELS.resume, {
        loopId,
        ...(addIterations === undefined ? {} : { addIterations }),
        ...(expectedRevision === undefined ? {} : { expectedRevision })
      })
      .catch((error: unknown) => {
        throw loopChangedError(error, loopId, 'resumed')
      })
    printResult(response, json, (loop) => formatLoopChange('Resumed', loop))
  }
}
