import type { ResourceProviderFrame, ResourceProviderRequest } from '@quirky/plugin-sdk'
import { resolveResourceResume } from '@quirky/plugin-sdk/live-resources'

type Step = { title: string; status: string; costMicros: number | null; changedAt: number }
type Build = { revision: number; steps: Map<string, Step> }

/** Stands in for a real build service, in memory. */
export class Builds {
  /** A new worker can't know what an earlier one sent, so its cursors start over. */
  private readonly epoch = crypto.randomUUID()
  private readonly builds = new Map<string, Build>()

  record(key: string, id: string, step: Omit<Step, 'changedAt'>): number {
    const build = this.builds.get(key) ?? { revision: 0, steps: new Map<string, Step>() }
    build.revision += 1
    build.steps.set(id, { ...step, changedAt: build.revision })
    this.builds.set(key, build)
    return build.revision
  }

  read({ key, schema, since }: ResourceProviderRequest): ResourceProviderFrame {
    const build = this.builds.get(key)
    if (!build) {
      return { kind: 'missing' }
    }
    const { epoch } = this
    const { revision } = build
    const recordsAfter = (after: number) =>
      [...build.steps]
        .filter(([, step]) => step.changedAt > after)
        .map(([id, step]) => ({ id, value: valueFor(schema, step) }))
    const current = {
      cursor: { schema, epoch, revision },
      freshness: { observedAt: Date.now(), staleAt: null },
      coverage: { state: 'complete' as const, missing: [] },
      health: { state: 'healthy' as const, reason: null }
    }
    const resume = since && resolveResourceResume({ epoch, revision, oldestRevision: 0 }, since)
    if (resume?.ok) {
      const { afterRevision } = resume
      return {
        ...current,
        kind: 'change',
        base: afterRevision,
        changed: recordsAfter(afterRevision),
        removed: []
      }
    }
    return {
      ...current,
      kind: 'snapshot',
      reset: resume ? resume.reset : null,
      records: recordsAfter(0)
    }
  }
}

/** Version 1 readers never learn that costs exist. */
function valueFor(schema: number, { title, status, costMicros }: Step) {
  return schema === 1
    ? { title, status }
    : { title, status, cost: { micros: costMicros, currency: 'USD' } }
}
