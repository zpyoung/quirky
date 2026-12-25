import { z } from 'zod'
import { digestSchema } from '../content-digest'
import { handoffTransport, symbolKind } from '../extraction/module-facts'
import { relativePath } from '../refresh/index-view'
import { savedView } from '../refresh/saved-view'
import { generationRecordSchema } from '../store/index-generation'

/** Raise the number when a resolver would give another answer for the same index. */
export const RESOLVERS = {
  symbols: 'symbol-links@1',
  'electron-ipc': 'electron-ipc@1',
  'electron-push': 'electron-ipc@1',
  'preload-bridge': 'preload-bridge@1',
  'runtime-rpc': 'runtime-rpc@1',
  event: 'events@1',
  'plugin-command': 'quirky-plugin-api2@1',
  'plugin-request': 'quirky-plugin-api2@1',
  'plugin-export': 'quirky-plugin-api2@1',
  'plugin-job': 'quirky-plugin-api2@1'
} as const satisfies Record<z.infer<typeof handoffTransport> | 'symbols', string>

const name = z.string().min(1).max(600)
const symbolName = z.string().min(1).max(1024)
const count = z.int().nonnegative()
const range = z.tuple([count, count, count, count])

const flowStart = z.union([
  /** Without a symbol, everything the file exports. */
  z.strictObject({ path: relativePath, symbol: symbolName.optional() }),
  z
    .strictObject({
      transport: handoffTransport,
      name,
      /** The plugin that answers a request, export, command or job. */
      provider: name.optional(),
      version: z.int().positive().max(1_000_000).optional(),
      /** The plugin that asks. Leave it out to check no declaration of a consumer. */
      consumer: name.optional()
    })
    .refine(({ transport, provider }) => provider !== undefined || !transport.startsWith('plugin-'))
])

/** As far and as many steps as one question can ask for. */
export const WHOLE_FLOW = { depth: 12, nodes: 400 } as const

export const flowInput = z.strictObject({
  index: z.union([z.strictObject({ generationId: digestSchema }), savedView]),
  start: flowStart,
  /** Answer only when the index still describes the workspace. This reads the workspace. */
  requireCurrent: z.boolean().default(false),
  depth: z.int().min(1).max(WHOLE_FLOW.depth).default(6),
  /** Steps in the whole answer. Each leads to one place in the code. */
  nodes: z.int().min(1).max(WHOLE_FLOW.nodes).default(150),
  cursor: z
    .string()
    .regex(/^[a-f0-9]{32}\.[a-f0-9]{32}$/)
    .optional()
})

export const impactInput = flowInput.extend({
  /** Adds `relatedTests` to the answer. Without it the answer is the one from before 1.1.0. */
  relatedTests: z.literal(true).optional()
})

export const flowSite = z.strictObject({
  path: z.string(),
  /** Null for code that runs when the module loads. */
  symbol: z.string().nullable(),
  surface: z.string(),
  test: z.literal(true).optional()
})

const citation = z.strictObject({
  role: z.enum(['site', 'target', 'registration', 'declaration']),
  path: z.string(),
  contentDigest: z.string(),
  range
})

export const contract = z.strictObject({
  transport: handoffTransport,
  name: z.string().nullable(),
  provider: z.string().optional(),
  version: count.nullable().optional()
})

export const stepStatus = z.enum([
  /** The source names one target. */
  'resolved',
  /** One likely target that code can replace, or that only a name or a shape suggests. */
  'candidate',
  'ambiguous',
  'dynamic',
  'unresolved'
])

export const flowStep = z.strictObject({
  id: digestSchema,
  /** The step this one follows from. */
  parent: digestSchema.nullable(),
  direction: z.enum(['start', 'downstream', 'upstream']),
  depth: count,
  /** What the source does. None of them says that it ran. */
  kind: z.enum(['entry', 'call', 'may_dispatch', 'callback', 'queued', 'declaration', 'reference']),
  status: stepStatus,
  reason: z.string().optional(),
  resolver: z.string(),
  from: flowSite.nullable(),
  to: flowSite.nullable(),
  /** The names a target that is no symbol was called by. */
  target: z.string().optional(),
  targetKind: symbolKind.optional(),
  /** Digest of the target's signature, to compare with another generation. */
  signature: digestSchema.nullable().optional(),
  via: contract.optional(),
  citations: z.array(citation),
  /** The branches that lead to the call, outermost first. */
  branches: z.array(
    z.strictObject({ kind: z.string(), range, predicate: digestSchema.nullable() })
  ),
  branchesOmitted: count.optional(),
  effects: z
    .array(
      z.strictObject({ kind: z.enum(['write', 'delete', 'outside']), name: z.string(), range })
    )
    .optional(),
  effectsOmitted: count.optional(),
  candidates: z
    .array(z.strictObject({ path: z.string(), symbol: z.string().nullable() }))
    .optional(),
  candidatesOmitted: count.optional(),
  /** Why the walk doesn't go on from here. */
  stop: z.enum(['seen', 'cycle', 'depth', 'test', 'unproven', 'boundary']).optional()
})

const limitReason = z.enum(['depth', 'nodes', 'time', 'source_bytes', 'matches', 'index_coverage'])

export const flowResult = z.strictObject({
  /**
   * `empty`: the index was read and has nothing. `partial`: something was left out.
   * `stale`: the index or the cursor belongs to another state of the workspace.
   * `unavailable`: there is no index to read.
   */
  status: z.enum(['ok', 'partial', 'empty', 'stale', 'unavailable']),
  reason: z.string().optional(),
  generation: z
    .strictObject({
      id: digestSchema,
      source: generationRecordSchema.shape.source,
      complete: z.boolean()
    })
    .optional(),
  steps: z.array(flowStep),
  /** Steps in the whole answer, of which this is one page. */
  total: count,
  cursor: z.string().nullable(),
  limits: z.array(limitReason),
  omitted: z.strictObject({
    /** Functions that were found but not looked into. */
    unvisited: count,
    /** Calls on values no index can place, such as `items.map()`. */
    dynamicCalls: count,
    /** Entries that `surfaces` had no room for. */
    surfaces: count
  }),
  /** What each part of the evidence shows. One never stands in for another. */
  evidence: z.strictObject({
    declared: z.enum(['yes', 'no', 'not_applicable']),
    /** `unproven`: a registration with a computed name may be the one. */
    registered: z.enum(['yes', 'unproven', 'no', 'not_applicable']),
    /** `production`: code outside tests calls it or sends to it. `unproven`: such code might. */
    callers: z.enum(['production', 'unproven', 'tests_only', 'none'])
  }),
  surfaces: z.array(z.strictObject({ surface: z.string(), production: count, tests: count })),
  /** Tests of files that only import what was asked about. The steps name every other test. */
  relatedTests: z
    .strictObject({
      items: z.array(
        z.strictObject({
          from: flowSite,
          /** The dependent file it tests. */
          uses: z.string(),
          status: z.literal('candidate'),
          reason: z.literal('tests_dependent_file'),
          citations: z.array(citation)
        })
      ),
      omitted: count
    })
    .optional(),
  /** No service records who owns code yet, so no step has an owner ID. */
  ownership: z.literal('unavailable')
})

export type FlowInput = z.output<typeof impactInput>
export type FlowStart = FlowInput['start']
export type FlowStep = z.infer<typeof flowStep>
export type FlowResult = z.infer<typeof flowResult>
export type FlowLimit = z.infer<typeof limitReason>
export type FlowSite = z.infer<typeof flowSite>
export type Citation = z.infer<typeof citation>
export type Contract = z.infer<typeof contract>
export type StepStatus = z.infer<typeof stepStatus>
