// Every module Quirky's approved Pi extension may run, and every message each one may exchange.
// Adding a module: its contract here, its handlers in `src/main/pi/harness-bridge/host-modules.ts`,
// its message types in the plugin SDK, and its own code in the plugin's extension.

import { z } from 'zod'
import type { PI_BOLT_HARNESS_MODULES } from '../pi-bolt-harness-compatibility'
import { TOOL_SELECTION_CONTRACT } from './tool-selection-contract'

type ProbedModuleId = (typeof PI_BOLT_HARNESS_MODULES)[number]['id']

/** A question the extension asks the host. It never changes anything, so it may be asked again. */
export type HarnessRequestContract<P = unknown, R = unknown> = {
  params: z.ZodType<P>
  result: z.ZodType<R>
}

/** What the host tells the extension to do. `safe` commands may run twice, so an unconfirmed one is
 *  sent again; the host only asks what became of the others. */
export type HarnessCommandContract<P = unknown, R = unknown> = HarnessRequestContract<P, R> & {
  repeat: 'safe' | 'never'
}

export type HarnessModuleContract = {
  id: string
  /** The name a chat row and the command line print. */
  name: string
  /** `write` modules change files, tools or what the model is sent; they never run on a build
   *  Quirky hasn't tested. */
  access: 'read' | 'write'
  /** The probed parts of Pi-Bolt it cannot do without. */
  needs: readonly ProbedModuleId[]
  requests: Readonly<Record<string, HarnessRequestContract>>
  /** Facts the extension reports; each is stored before it is acknowledged. */
  events: Readonly<Record<string, z.ZodType>>
  commands: Readonly<Record<string, HarnessCommandContract>>
}

const count = z.number().int().nonnegative()
const runTotals = z.object({ runs: count, toolCalls: count, toolFailures: count })

export const RUN_SUMMARY_CONTRACT = {
  id: 'run-summary',
  name: 'Run summary',
  access: 'read',
  needs: ['turn-settlement', 'tool-trace'],
  requests: { totals: { params: z.object({}), result: runTotals } },
  events: {
    'run-finished': z.object({ toolCalls: count, toolFailures: count, durationMs: count })
  },
  commands: {
    'show-totals': { params: runTotals, result: z.object({ shown: z.boolean() }), repeat: 'safe' }
  }
} as const satisfies HarnessModuleContract

export const HARNESS_MODULE_CONTRACTS: readonly HarnessModuleContract[] = [
  RUN_SUMMARY_CONTRACT,
  TOOL_SELECTION_CONTRACT
]

export function harnessModuleContract(id: string): HarnessModuleContract | undefined {
  return HARNESS_MODULE_CONTRACTS.find((contract) => contract.id === id)
}
