// What the delegation module of a Pi chat and Quirky say to each other. The extension passes on what
// its agent asks and which tools it has; Quirky decides, runs the work and keeps every limit.

import { z } from 'zod'
import { DELEGATION_LIMITS, delegatedTaskRequestSchema } from '../delegation/delegated-task'
import type { HarnessModuleContract } from './harness-module-contracts'

const name = z.string().min(1).max(256)
/** The tool call that asks. */
const call = { callId: name }

/** Words for the agent. `refused` ends the matter; `running` can be asked for again. */
const answer = z.object({
  status: z.enum(['running', 'settled', 'refused']),
  /** The delegation, unless it was refused. */
  id: z.string().nullable(),
  text: z.string()
})

/** Shorter than a request of the bridge may take, so the answer arrives before its deadline. */
const waitMs = z.number().int().min(0).max(20_000)

export const DELEGATION_CONTRACT = {
  id: 'delegation',
  name: 'Delegation',
  access: 'write',
  needs: ['turn-context', 'extension-tools', 'tool-guard', 'tool-trace', 'turn-settlement'],
  requests: {
    start: {
      params: z.object({
        ...call,
        background: z.boolean(),
        tasks: z.array(delegatedTaskRequestSchema).min(1).max(DELEGATION_LIMITS.tasks),
        /** The tools the person lets this agent use now. */
        leadTools: z.array(name).max(1000)
      }),
      result: answer
    },
    results: {
      params: z.object({ ...call, id: name.nullable(), waitMs }),
      result: answer
    },
    /** Without an `id`: whatever the call waits for. */
    stop: {
      params: z.object({ ...call, id: name.nullable(), taskId: name.nullable() }),
      result: answer
    }
  },
  events: {},
  commands: {}
} as const satisfies HarnessModuleContract
