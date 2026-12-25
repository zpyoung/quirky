// Reads what the code intelligence plugin answers, without trusting its shape: a newer one may add
// fields and words, and none of that may break a chat.

import { z } from 'zod'
import type { ImpactStep } from '../../../shared/harness-bridge/change-impact-contract'

const count = z.number().int().nonnegative()
const digest = z.string().regex(/^[a-f0-9]{32,64}$/)
/** `[startLine, startColumn, endLine, endColumn]`, lines from 1. */
const range = z.tuple([count, count, count, count])
const LABEL = 600
const label = z.string().transform((text) => text.slice(0, LABEL))

const site = z.object({
  path: z.string(),
  symbol: z.string().nullable(),
  surface: z.string(),
  test: z.boolean().default(false)
})
const citation = z.object({ role: label, path: z.string(), contentDigest: z.string(), range })

const flowStep = z.object({
  id: digest,
  parent: digest.nullable(),
  direction: z.enum(['start', 'downstream', 'upstream']),
  depth: count,
  kind: label,
  status: z.enum(['resolved', 'candidate', 'ambiguous', 'dynamic', 'unresolved']),
  reason: label.optional(),
  from: site.nullable(),
  to: site.nullable(),
  target: label.optional(),
  via: z
    .object({
      transport: z.string(),
      name: z.string().nullable(),
      provider: z.string().optional(),
      version: count.nullable().optional()
    })
    .optional(),
  citations: z.array(citation),
  branches: z.array(z.object({ kind: label, range })).default([]),
  effects: z.array(z.object({ kind: label, name: label, range })).default([]),
  candidates: z.array(z.object({ path: z.string(), symbol: z.string().nullable() })).default([]),
  candidatesOmitted: count.default(0),
  stop: label.optional()
})
export type FlowStep = z.infer<typeof flowStep>

const relatedTests = z.object({
  items: z.array(z.object({ from: site, uses: z.string(), citations: z.array(citation) })),
  omitted: count
})

export const flowAnswer = z.object({
  status: z.enum(['ok', 'partial', 'empty', 'stale', 'unavailable']),
  reason: label.optional(),
  generation: z.object({ id: digest, source: z.object({ workspaceId: z.string() }) }).optional(),
  steps: z.array(flowStep),
  cursor: z.string().nullable(),
  limits: z.array(label),
  omitted: z.object({ unvisited: count, dynamicCalls: count }),
  relatedTests: relatedTests.optional()
})
export type FlowAnswer = z.infer<typeof flowAnswer>

const generation = z.object({
  id: digest,
  source: z.object({ workspaceId: z.string() }),
  coverage: z.object({ complete: z.boolean() })
})
export const refreshAnswer = z.discriminatedUnion('status', [
  z.object({ status: z.literal('ready'), generation }),
  z.object({ status: z.literal('building'), done: count, total: count }),
  z.object({ status: z.literal('cancelled') }),
  z.object({ status: z.literal('unavailable'), reason: label })
])
export const indexStatus = z.object({ status: z.string(), generation: generation.optional() })

/** The parts of a declaration that say what it promises and what it does. */
export const moduleSymbols = z.object({
  items: z.array(
    z.object({
      name: z.string(),
      kind: z.string(),
      signature: z.string().nullable(),
      /** A private member. */
      sealed: z.boolean().optional(),
      digest: z.string(),
      range
    })
  ),
  cursor: z.string().nullable()
})
export const moduleExports = z.object({
  items: z.array(
    z.object({
      name: z.string(),
      target: z.object({
        to: z.string(),
        path: z.string().optional(),
        symbol: z.string().nullable().optional()
      })
    })
  ),
  cursor: z.string().nullable()
})

const named = ({ path, symbol }: { path: string; symbol: string | null }): string =>
  symbol === null ? path : `${path}#${symbol}`

/** One step as the chat gets it: where it leads, and the line of the source that says so. */
export function impactStep(step: FlowStep, before: boolean): ImpactStep {
  const { id, parent, depth, direction, kind, status, reason, via, target, citations } = step
  // Upstream, the step adds who uses the code; everywhere else, what the code leads to.
  const found = direction === 'upstream' ? step.from : step.to
  const cited = citations.find(({ role }) => role === 'site') ?? citations[0]
  const own = citations.find(({ path }) => path === found?.path)
  const used = direction === 'upstream' ? step.to?.symbol : (step.to?.symbol ?? target)
  return {
    id,
    parent,
    depth,
    direction,
    kind,
    status,
    ...(reason === undefined ? {} : { reason }),
    at: found && { ...found, line: own?.range[0] ?? null },
    cited: cited ? { path: cited.path, line: cited.range[0] } : null,
    names: used?.split(/[.>]/).at(-1) ?? null,
    ...(via === undefined
      ? {}
      : {
          via: [via.transport, via.provider, via.name ?? '(computed name)']
            .filter(Boolean)
            .join(' ')
        }),
    alternatives: step.candidates.slice(0, 4).map(named),
    before
  }
}

export const alternativesOf = ({ candidates }: FlowStep): string[] => candidates.map(named)
