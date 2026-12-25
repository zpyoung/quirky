import { applyResourceFrame, resourceViewState } from '@quirky/plugin-sdk/live-resources'
import { z } from 'zod'
import type { ResourceContext } from './approved-projects'

export const PIPELINES = 'quirky.pipelines'
const DELIVERY = { provider: PIPELINES, type: 'run-delivery' } as const
const MAX_RUNS = 5
const OPEN_READS = 2

const instant = z.iso.datetime({ offset: true }).transform((at) => Date.parse(at))
const recentSchema = z.object({
  runs: z
    .array(
      z.object({
        runId: z.string().min(1).max(200),
        pipelineName: z.string().trim().min(1),
        status: z.enum(['running', 'completed', 'stopped']),
        startedAt: instant,
        finishedAt: instant.nullable(),
        outputs: z.array(z.object({ id: z.string().min(1).max(256), path: z.string().min(1) })),
        outputCount: z.int().nonnegative()
      })
    )
    .max(MAX_RUNS),
  total: z.int().nonnegative()
})
type Run = z.infer<typeof recentSchema>['runs'][number]

const summarySchema = z.object({
  delivery: z.enum(['running', 'stopped', 'verified', 'unverified', 'unknown']),
  status: z.string().optional(),
  verification: z
    .object({ verified: z.int().nonnegative(), required: z.int().nonnegative() })
    .optional()
})

/** What Pipelines can prove about a finished run. Anything it leaves open stays `unknown`. */
export type Verification =
  | {
      state: 'verified' | 'unverified'
      verified: number
      required: number
      /** After this it only says what was true then. */
      validUntil: number
    }
  | { state: 'unknown' }
const UNKNOWN: Verification = { state: 'unknown' }

async function verificationOf(
  { liveResources }: ResourceContext,
  projectKey: string,
  { runId, status }: Run
): Promise<Verification> {
  const resource = { ...DELIVERY, key: runId }
  const answer = await liveResources.open({ projectKey, resource }).catch(() => null)
  if (answer?.status !== 'open') {
    return UNKNOWN
  }
  const result = applyResourceFrame(null, answer.frame, {
    resource: { ...resource, projectKey },
    schemas: [1]
  })
  if (result.status !== 'updated' || resourceViewState(result.view, Date.now()) !== 'current') {
    return UNKNOWN
  }
  const { records, freshness, expiresAt } = result.view
  const summary = summarySchema.safeParse(records.get('summary'))
  const { delivery, verification, status: provenStatus } = summary.data ?? {}
  // The list and the proof are two reads, and a run can start again between them.
  if (provenStatus !== status || !verification) {
    return UNKNOWN
  }
  return delivery === 'verified' || delivery === 'unverified'
    ? {
        state: delivery,
        verified: verification.verified,
        required: verification.required,
        validUntil: Math.min(freshness.staleAt ?? expiresAt, expiresAt)
      }
    : UNKNOWN
}

const fileName = (path: string) => path.split('/').findLast((part) => part !== '') ?? path

/** The last runs of a project, or null when Pipelines is off or not shared with it. */
export async function recentRuns(context: ResourceContext, projectKey: string) {
  const answer = await context.requests.send({
    pluginKey: PIPELINES,
    projectKey,
    name: 'runs.recent',
    version: 1,
    input: { limit: MAX_RUNS }
  })
  if (!answer.available) {
    return null
  }
  const { runs, total } = recentSchema.parse(answer.result)
  const proofs = new Map<string, Verification>()
  const waiting = runs.filter(({ status }) => status === 'completed')
  await Promise.all(
    Array.from({ length: OPEN_READS }, async () => {
      for (let run = waiting.shift(); run; run = waiting.shift()) {
        proofs.set(run.runId, await verificationOf(context, projectKey, run))
      }
    })
  )
  return {
    total,
    isComplete: [...proofs.values()].every(({ state }) => state !== 'unknown'),
    items: runs.map(({ runId, pipelineName, outputs, ...run }) => ({
      ...run,
      id: runId,
      name: pipelineName,
      outputs: outputs.map(({ id, path }) => ({ id, name: fileName(path) })),
      /** Null while a run goes on or when it was stopped, because there is nothing to prove yet. */
      verification: proofs.get(runId) ?? null
    }))
  }
}
