// Every module Quirky's approved Pi extension may run, and every message each one may exchange.
// Adding a module: its contract here, its handlers in `src/main/pi/harness-bridge/host-modules.ts`,
// its message types in the plugin SDK, and its own code in the plugin's extension.

import { z } from 'zod'
import type { PI_BOLT_HARNESS_MODULES } from '../pi-bolt-harness-compatibility'
import { REPORT_TEMPLATE_IDS } from './present-report'

type ProbedModuleId = (typeof PI_BOLT_HARNESS_MODULES)[number]['id']

/** What the extension asks of the host. Asking the same again never does a thing twice. */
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

/** Proof that a report is in this chat: one view of one session, at one revision. */
const viewReceipt = z.object({
  v: z.literal(1),
  session: z.string(),
  viewId: z.string(),
  version: z.number().int().positive(),
  template: z.enum(REPORT_TEMPLATE_IDS)
})

/** The same call and report always name the same view, however often they are sent. */
const presentCall = z.object({ callId: z.string().min(1).max(1024), report: z.unknown() })

export const PRESENT_CONTRACT = {
  id: 'present',
  name: 'Reports',
  // It gives the model a tool, which changes what every request of the chat sends.
  access: 'write',
  needs: ['extension-tools'],
  requests: {
    publish: {
      params: presentCall,
      result: z.discriminatedUnion('status', [
        z.object({ status: z.literal('shown'), receipt: viewReceipt }),
        z.object({
          status: z.literal('refused'),
          errors: z.array(z.object({ path: z.string(), message: z.string() }))
        }),
        /** This chat can't show views; nothing was written. */
        z.object({ status: z.literal('unavailable') })
      ])
    },
    /** What became of an earlier `publish`, answered after every write that was ahead of it. */
    receipt: { params: presentCall, result: z.object({ receipt: viewReceipt.nullable() }) }
  },
  events: {},
  commands: {}
} as const satisfies HarnessModuleContract

export const HARNESS_MODULE_CONTRACTS: readonly HarnessModuleContract[] = [
  RUN_SUMMARY_CONTRACT,
  PRESENT_CONTRACT
]

export function harnessModuleContract(id: string): HarnessModuleContract | undefined {
  return HARNESS_MODULE_CONTRACTS.find((contract) => contract.id === id)
}
