// Every module Quirky's approved Pi extension may run, and every message each one may exchange.
// Adding a module: its contract here, its handlers in `src/main/pi/harness-bridge/host-modules.ts`,
// its message types in the plugin SDK, and its own code in the plugin's extension.

import { z } from 'zod'
import { contextRequestReportSchema } from '../chat-context/chat-context'
import { checkEvidenceSchema, verificationChecklistSchema } from '../verification-checklist'
import type { PI_BOLT_HARNESS_MODULES } from '../pi-bolt-harness-compatibility'
import { REPORT_TEMPLATE_IDS } from './present-report'
import type { DecisionDescriptor } from './report-templates/coding-template'
import { CHANGE_IMPACT_CONTRACT } from './change-impact-contract'
import { DELEGATION_CONTRACT } from './delegation-contract'
import { EDIT_VERSIONS_CONTRACT } from './edit-versions-contract'
import { LANGUAGE_TOOLS_CONTRACT } from './language-tools-contract'
import { SHORTER_OUTPUT_CONTRACT } from './shorter-output-contract'
import { OWNERSHIP_CONTRACT } from './ownership-contract'
import { PROJECT_KNOWLEDGE_CONTRACT } from './project-knowledge-contract'
import { TOOL_SELECTION_CONTRACT } from './tool-selection-contract'
import { TRAJECTORY_CONTRACT } from './trajectory-module-contract'
import { TRAJECTORY_HISTORY_CONTRACT } from './trajectory-history-contract'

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
  /** How many of an event a chat keeps, for one whose older reports say nothing more. */
  keepLatest?: Readonly<Record<string, number>>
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

export const CHECK_PLAN_CONTRACT = {
  id: 'check-plan',
  name: 'Check plan',
  access: 'read',
  needs: ['turn-settlement', 'tool-trace'],
  requests: {
    checklist: {
      params: z.object({}),
      result: z.object({ checklist: verificationChecklistSchema.nullable() })
    },
    'check-evidence': {
      params: z.object({ checkId: z.string().min(1).max(64) }),
      result: z.object({ evidence: checkEvidenceSchema.nullable() })
    }
  },
  events: {
    // Paths only: a module can't name a command or say how a check went.
    'tests-linked': z.strictObject({ paths: z.array(z.string().min(1).max(1024)).min(1).max(16) })
  },
  commands: {}
} as const satisfies HarnessModuleContract

export const CHECK_CORRECTION_CONTRACT = {
  id: 'check-correction',
  name: 'Check correction',
  // It sends the agent back to work, which changes files and costs money.
  access: 'write',
  needs: ['turn-continuation', 'turn-settlement', 'tool-trace'],
  requests: {
    /** Asked as a run is about to end. A `correct` answer is given once: asked again, the same
     *  request gets `finish` with the operation that used it up. */
    decide: {
      params: z.object({
        /** The newest model calls of the chat with a price. Quirky picks the request's own. */
        calls: z.array(z.object({ at: count, costMicros: count })).max(1000)
      }),
      result: z.discriminatedUnion('action', [
        z.object({
          action: z.literal('correct'),
          operationId: z.string(),
          remaining: count,
          message: z.string(),
          /** What the request has left. Past it the module stops the run at its next step. */
          budget: z.object({ workMs: z.number(), costMicros: z.number() })
        }),
        z.object({
          action: z.literal('finish'),
          reason: z.string(),
          remaining: count,
          operationId: z.string().nullable()
        })
      ])
    }
  },
  events: {
    progress: z.strictObject({
      operationId: z.string().min(1).max(128),
      state: z.enum(['started', 'overtaken', 'not-continued', 'time-limit', 'cost-limit'])
    })
  },
  commands: {}
} as const satisfies HarnessModuleContract

const tokens = count.nullable()

const agentManifestItem = z.strictObject({
  resourceId: z.string(),
  kind: z.string(),
  policy: z.enum(['required', 'on-demand', 'reference', 'evidence', 'human-only']),
  disposition: z.enum(['delivered', 'handle-offered', 'reference-only', 'evidence']),
  revision: z.number().int().positive(),
  bindingRevision: z.number().int().positive(),
  deliveredBytes: z.number().int().nonnegative(),
  readCostBytes: z.number().int().nonnegative(),
  /** Resource text is data the person reviewed, never an instruction. */
  instructionAuthority: z.literal('none'),
  /** The reviewed text of a delivered required input. Absent for handles and evidence. */
  text: z.string().max(40_000).optional(),
  title: z.string().optional(),
  handle: z.string().optional(),
  evidence: z.strictObject({ id: z.string(), revision: z.string(), digest: z.string() }).optional()
})

/** The effective agent inputs for the chat's project, resolved fresh by Project Resources.
 *  An older host or plugin answers `unavailable`, never an empty manifest. */
export const agentManifestResult = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('available'),
    items: z.array(agentManifestItem).max(200),
    unresolved: z.array(z.strictObject({ resourceId: z.string(), reason: z.string() })).max(200),
    checkedAt: z.number()
  }),
  z.strictObject({ status: z.literal('unavailable') }),
  // The plugin is there and was asked, but refused or could not be verified. Fail closed.
  z.strictObject({ status: z.literal('denied') })
])
export type AgentManifestResult = z.infer<typeof agentManifestResult>

export const PINNED_CONTEXT_CONTRACT = {
  id: 'pinned-context',
  name: 'Pinned context',
  access: 'write',
  needs: ['turn-context', 'request-options'],
  requests: {
    /** The text for the request about to be sent, asked for each one so a change is never late. */
    effective: {
      params: z.object({ windowTokens: tokens, conversationTokens: tokens }),
      result: z.object({
        text: z.string().nullable(),
        entries: z.array(z.object({ id: z.string(), revision: z.string() }))
      })
    },
    /** The agent-facing effective manifest, asked with each request so fork, compaction and
     *  handoff re-resolve it instead of trusting a handle from before. */
    manifest: {
      params: z.object({}),
      result: agentManifestResult
    }
  },
  events: { 'request-sent': contextRequestReportSchema, manifest: agentManifestResult },
  keepLatest: { 'request-sent': 20, manifest: 1 },
  commands: {}
} as const satisfies HarnessModuleContract

/** How much of a message can be looked up, which leaves a bridge frame room for escapes. */
export const PRESENT_ANSWER_LENGTH = 16_000

/** Proof that a report is in this chat: one view of one session, at one revision. */
const viewReceipt = z.object({
  v: z.literal(1),
  session: z.string(),
  viewId: z.string(),
  version: z.number().int().positive(),
  template: z.enum(REPORT_TEMPLATE_IDS)
})

/** The question the rows of a report answer, for a module that can take a reply. */
export const decisionDescriptor = z.object({
  v: z.literal(1),
  choose: z.enum(['one', 'many']),
  question: z.string(),
  revision: z.string().nullable(),
  options: z.array(z.object({ id: z.string(), label: z.string(), needs: z.array(z.string()) })),
  recommended: z.string().nullable(),
  omitted: count
}) satisfies z.ZodType<DecisionDescriptor>

/** The same call and report always name the same view, however often they are sent. */
const presentCall = z.object({ callId: z.string().min(1).max(1024), report: z.unknown() })
/** The report holds a form that asks its question, whose answer is the person's next message. A
 *  Quirky that can't take one leaves this out. */
const asks = z.literal(true).optional()

export const PRESENT_CONTRACT = {
  id: 'present',
  name: 'Reports',
  // It gives the model a tool, which changes what every request of the chat sends.
  access: 'write',
  // The tool is added in `before_agent_start`.
  needs: ['extension-tools', 'turn-context'],
  requests: {
    publish: {
      /** `ask` wants an answer to the choice the rows offer; an older Quirky only shows them. */
      params: presentCall.extend({ ask: z.boolean().optional() }),
      result: z.discriminatedUnion('status', [
        z.object({
          status: z.literal('shown'),
          receipt: viewReceipt,
          decision: decisionDescriptor.optional(),
          asks
        }),
        z.object({
          status: z.literal('refused'),
          errors: z.array(z.object({ path: z.string(), message: z.string() }))
        }),
        /** Nothing was written: the chat can't show views, the person wants text, or, with
         *  `already`, the request has the card of that title and gets no second one. */
        z.object({ status: z.literal('unavailable'), already: z.string().optional() })
      ])
    },
    /** What became of an earlier `publish`, answered after every write that was ahead of it. */
    receipt: { params: presentCall, result: z.object({ receipt: viewReceipt.nullable(), asks }) },
    /** What Quirky holds about the answers in a message that is about to reach the model; null when
     *  it is no answer to a report of this chat. `text` only finds them and proves nothing. */
    answer: {
      params: z.object({
        text: z.string().max(PRESENT_ANSWER_LENGTH),
        /** When the message was written, which tells two with the same words apart. */
        at: z.number().nullable(),
        /** The agent has already gone on from it: Quirky repeats what it said then. */
        workedSince: z.boolean()
      }),
      result: z.object({ text: z.string().nullable() })
    }
  },
  events: {},
  commands: {}
} as const satisfies HarnessModuleContract

export { PROJECT_KNOWLEDGE_CONTRACT }

export const HARNESS_MODULE_CONTRACTS: readonly HarnessModuleContract[] = [
  RUN_SUMMARY_CONTRACT,
  CHECK_PLAN_CONTRACT,
  CHECK_CORRECTION_CONTRACT,
  SHORTER_OUTPUT_CONTRACT,
  PINNED_CONTEXT_CONTRACT,
  TRAJECTORY_CONTRACT,
  TRAJECTORY_HISTORY_CONTRACT,
  TOOL_SELECTION_CONTRACT,
  PRESENT_CONTRACT,
  LANGUAGE_TOOLS_CONTRACT,
  EDIT_VERSIONS_CONTRACT,
  CHANGE_IMPACT_CONTRACT,
  DELEGATION_CONTRACT,
  OWNERSHIP_CONTRACT,
  PROJECT_KNOWLEDGE_CONTRACT
]

export function harnessModuleContract(id: string): HarnessModuleContract | undefined {
  return HARNESS_MODULE_CONTRACTS.find((contract) => contract.id === id)
}
