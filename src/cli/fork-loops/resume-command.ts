import { LOOPS_CHANNELS } from '../../shared/fork-loops/api'
import {
  LOOPS_DECISIONS_RUNTIME_CAPABILITY,
  LOOPS_RUNTIME_CAPABILITY
} from '../../shared/fork-loops/capability'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { CommandHandler } from '../dispatch'
import { getOptionalPositiveIntegerFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { formatLoopChange } from './format'
import { requireLoopCapability } from './loop-host-capability'

const NO_LOOPS =
  'The running Quirky runtime does not support loops. Update or restart Quirky and try again.'

export const LOOP_RESUME_HANDLERS: Record<string, CommandHandler> = {
  'loop resume': async (context) => {
    const { client, flags, json } = context
    const capabilities = await requireLoopCapability(context, LOOPS_RUNTIME_CAPABILITY, NO_LOOPS)
    const addIterations = getOptionalPositiveIntegerFlag(flags, 'add-iterations')
    const loopId = getRequiredStringFlag(flags, 'loop-id')
    const seen = capabilities.includes(LOOPS_DECISIONS_RUNTIME_CAPABILITY)
      ? (await client.call<LoopSnapshot>(LOOPS_CHANNELS.get, { loopId })).result
      : undefined
    const response = await client
      .call<LoopSnapshot>(LOOPS_CHANNELS.resume, {
        loopId,
        ...(addIterations === undefined ? {} : { addIterations }),
        ...(seen?.revisions ? { expectedRevision: seen.revisions.action } : {})
      })
      .catch((error: unknown) => {
        throw error instanceof RuntimeClientError && error.code === 'loop_changed'
          ? new RuntimeClientError(
              error.code,
              `The loop changed meanwhile, so it was not resumed. Look at it again with: quirky loop show ${loopId}`
            )
          : error
      })
    printResult(response, json, (loop) => formatLoopChange('Resumed', loop))
  }
}
