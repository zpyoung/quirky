// What the impact tools of a Pi chat and Quirky say to each other. A granted plugin owns the index and
// the graph; Quirky binds each question to the chat's own workspace and keeps the pages of an answer.

import { z } from 'zod'
import type { HarnessModuleContract } from './harness-module-contracts'
import { LANGUAGE_TOOLS_CONTRACT, LANGUAGE_TOOLS_LIMITS } from './language-tools-contract'

export const CHANGE_IMPACT_LIMITS = {
  /** Steps on one page. */
  steps: 16,
  tests: 12,
  checks: 12,
  contracts: 24,
  /** Leaves an answer well inside one message of the bridge. */
  answerBytes: 40 * 1024
} as const

/** What the extension calls its tools. They only read. */
export const CHANGE_IMPACT_TOOL_NAMES = ['quirky_change_impact', 'quirky_trace_flow'] as const

const count = z.number().int().nonnegative()
const path = z.string().min(1).max(4096)
const name = z.string().min(1).max(500)
const digest = z.string().regex(/^[a-f0-9]{32,64}$/)
/** Names a place in one answer. It is worth nothing once the grant or the source changed. */
const cursor = z.string().min(1).max(64)
/** What the plugin calls something, passed on as a short text. */
const label = z.string().max(600)

const start = z.union([
  z.object({ path, symbol: name.optional() }),
  z.object({
    transport: z.string().min(1).max(64),
    name,
    provider: name.optional(),
    version: count.optional()
  })
])

/** Why there is no answer. None of these means that nothing depends on the code. */
const unavailable = z.object({
  status: z.literal('unavailable'),
  reason: z.enum([
    /** No plugin here offers these questions, or it has no grant at all. */
    'no-provider',
    'not-enabled',
    'not-granted',
    /** The plugin is from before chats could use it. */
    'outdated',
    'peer-unsupported',
    'workspace-unavailable',
    /** The plugin couldn't index the workspace; `detail` says why in its own word. */
    'not-indexed',
    /** The file or name isn't in the index. */
    'not-found',
    /** No edit of this chat is known, so there is nothing to start from. */
    'no-edits',
    'cursor-expired',
    'failed'
  ]),
  detail: label.optional()
})

const place = z.object({
  path: z.string(),
  line: count.nullable(),
  symbol: z.string().nullable(),
  /** The part of the product the file belongs to, such as `mobile` or `runtime`. */
  surface: z.string(),
  test: z.boolean()
})

const step = z.object({
  /** The plugin's own ID, the same for everyone who asks about the same source. */
  id: digest,
  parent: digest.nullable(),
  depth: count,
  direction: z.enum(['start', 'downstream', 'upstream']),
  kind: label,
  /** Only `resolved` is named by the source. Everything else is inferred, and `reason` says how. */
  status: z.enum(['resolved', 'candidate', 'ambiguous', 'dynamic', 'unresolved']),
  reason: label.optional(),
  /** The code this step leads to; null where nobody can place it. */
  at: place.nullable(),
  /** Where the source says so. */
  cited: z.object({ path: z.string(), line: count }).nullable(),
  /** The name on that line that the step is about, for a closer look. */
  names: label.nullable(),
  via: label.optional(),
  alternatives: z.array(label),
  /** The step is about the source from before the agent's edits. */
  before: z.boolean()
})

const contractChange = z.object({
  path: z.string(),
  symbol: z.string(),
  line: count.nullable(),
  /** `body`: what it promises is the same, only what it does changed. `through`: its own signature
   *  is the same, but it uses a name of its file that changed. */
  change: z.enum(['added', 'removed', 'signature', 'through', 'body']),
  exported: z.boolean()
})

const relatedTest = z.object({
  /** The step that names it; null when only an import ties the test to what changed. */
  step: digest.nullable(),
  path: z.string(),
  symbol: z.string().nullable(),
  line: count.nullable(),
  /** The code it uses, or the file it imports that depends on the change. */
  uses: z.string()
})

const page = {
  steps: z.array(step),
  cursor: cursor.nullable(),
  /** Steps after this page. */
  remaining: count
}

const requests = {
  /** Whether a granted provider answers now. It starts no plugin. */
  available: {
    params: z.object({}),
    result: z.discriminatedUnion('status', [
      z.object({ status: z.literal('ready'), provider: z.string() }),
      unavailable
    ])
  },
  /** As the one of `language-tools`: keeps what a file holds right before the agent edits it. */
  'before-edit': LANGUAGE_TOOLS_CONTRACT.requests['before-edit'],
  ask: {
    params: z.object({
      question: z.enum(['change_impact', 'trace_flow']),
      /** Null for the files the agent edited in this chat. */
      start: start.nullable(),
      /** Something may have changed files that nobody kept the original of. */
      missedEdits: z.boolean()
    }),
    result: z.discriminatedUnion('status', [
      /** The same question goes on with the index where it stopped. */
      z.object({ status: z.literal('building'), done: count, total: count }),
      z.object({
        status: z.literal('ok'),
        provider: z.string(),
        generation: digest,
        contracts: z.array(contractChange),
        contractsOmitted: count,
        ...page,
        /** Distinct places the answer names, tests apart. */
        surfaces: z.array(z.object({ surface: z.string(), code: count, tests: count })),
        /** Dependents of code that still promises the same, so none of them has to change. */
        unaffected: count,
        tests: z.array(relatedTest),
        testsOmitted: count,
        /** Checks whose paths cover what changed or depends on it. Nobody ran them for this. */
        checks: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            how: z.enum(['run', 'ci', 'skip', 'none'])
          })
        ),
        owners: z.discriminatedUnion('status', [
          z.object({ status: z.literal('none') }),
          z.object({ status: z.literal('unreadable') }),
          z.object({
            status: z.literal('known'),
            mechanisms: z.array(
              z.object({ id: z.string(), domain: z.string(), rule: label, stale: z.boolean() })
            )
          })
        ]),
        /** Why the answer may miss something, in fixed words or the plugin's own. */
        gaps: z.array(label),
        /** Other questions this provider lists for this chat. */
        offers: z.array(z.string())
      }),
      unavailable
    ])
  },
  more: {
    params: z.object({ cursor }),
    result: z.discriminatedUnion('status', [
      z.object({ status: z.literal('ok'), ...page }),
      unavailable
    ])
  },
  /** Everything one step rests on. */
  expand: {
    params: z.object({ step: z.string().regex(/^[a-f0-9]{8,64}$/) }),
    result: z.discriminatedUnion('status', [
      z.object({
        status: z.literal('ok'),
        step,
        citations: z.array(
          z.object({
            role: label,
            path: z.string(),
            line: count,
            endLine: count,
            version: z.string()
          })
        ),
        branches: z.array(z.object({ kind: label, line: count })),
        effects: z.array(z.object({ kind: label, name: label, line: count })),
        alternatives: z.array(label),
        alternativesOmitted: count
      }),
      unavailable
    ])
  },
  /** New compiler errors in the files that depend on an edit. */
  problems: {
    params: z.object({
      paths: z.array(path).min(1).max(LANGUAGE_TOOLS_LIMITS.files),
      missedEdits: z.boolean()
    }),
    result: LANGUAGE_TOOLS_CONTRACT.requests.check.result
  },
  /** One question to the language server: what an unproven call means, or the uses of a name when no
   *  index can say. */
  navigate: {
    params: z.object({
      kind: z.enum(['definition', 'references']),
      path,
      /** Without it, the first line that has the name. */
      line: count.min(1).optional(),
      symbol: name
    }),
    result: LANGUAGE_TOOLS_CONTRACT.requests.ask.result
  }
}

export const CHANGE_IMPACT_CONTRACT = {
  id: 'change-impact',
  name: 'Change impact',
  // The tools only read, but they change what every request of the chat sends.
  access: 'write',
  needs: ['extension-tools', 'turn-context', 'tool-trace'],
  requests,
  events: {},
  commands: {}
} as const satisfies HarnessModuleContract

type Answers = typeof requests
export type ImpactQuestion = z.infer<Answers['ask']['params']>
export type ImpactStart = z.infer<typeof start>
export type ImpactAnswer = z.infer<Answers['ask']['result']>
export type ImpactPage = z.infer<Answers['more']['result']>
export type ImpactDetail = z.infer<Answers['expand']['result']>
export type ImpactUnavailable = z.infer<typeof unavailable>
export type ImpactRefusal = ImpactUnavailable['reason']
export type ImpactStep = z.infer<typeof step>
export type ContractChange = z.infer<typeof contractChange>
export type RelatedTest = z.infer<typeof relatedTest>
export type ImpactOwners = Extract<ImpactAnswer, { status: 'ok' }>['owners']
