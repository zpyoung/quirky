import { deliverAlerts } from './workflow-alerts'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import { IssueStore } from '../issue-store'
import { IssuesService } from '../issues-service'
import { openStore } from '../profile.mjs'
import { installExchange } from '../issue-exchange'
import { IssueWorkflowEngine } from './workflow-engine'
import { workflowProviders } from './workflow-providers'
import { applyOwnerAnswers, publishOwnerRequests } from './workflow-owner-requests'
import { refreshSessions } from '../live-markers'

const claimed = z.object({
  lease: z.strictObject({ jobId: z.uuid(), token: z.uuid() }),
  job: z.object({
    handler: z.literal('automation'),
    version: z.literal(1),
    jobId: z.uuid(),
    checkpoint: z.unknown()
  })
})
const progress = z.object({ offset: z.number().int().nonnegative() }).nullable()

export async function automationJob(context: Context, input: unknown, disposed: () => boolean) {
  const { job, lease } = claimed.parse(input)
  const caller = context.invocation
  if (
    caller?.kind !== 'job' ||
    caller.subject !== lease.jobId ||
    job.jobId !== lease.jobId ||
    disposed()
  ) {
    throw new Error('scope_denied')
  }
  const { expiresAt } = await context.jobs.verify({ lease })
  const { path, generation } = await context.profile.directory()
  const catalog = await context.projects.catalog()
  const keys = catalog.approved.filter(
    (key) => caller.projectKeys.includes(key) && !catalog.detached.includes(key)
  )
  const offset = progress.parse(job.checkpoint)?.offset ?? 0
  const canRun = keys.length > 0 && existsSync(join(path, 'records.db'))
  const key = keys[offset % keys.length]
  let errors = 0
  if (canRun && key) {
    const approved = new Set([key])
    const store = new IssueStore(
      openStore(path),
      () => {
        if (disposed() || !generation || Date.now() >= expiresAt) {
          throw new Error('stale_lease')
        }
      },
      new Set(keys)
    )
    try {
      installExchange(store.connection())
      const service = new IssuesService({
        db: store,
        approved: () => approved,
        catalog: () => catalog
      })
      const { ports, validation } = await workflowProviders(store, context, key, catalog, lease)
      const check = () => context.jobs.verify({ lease })
      await check()
      const engine = new IssueWorkflowEngine({
        store,
        service,
        log: () => {
          errors++
        },
        validationContext: () => validation
      })
      const files = engine.createFileStore(() => join(path, 'workflows'))
      try {
        await files.materialize(key)
        engine.bindPorts(ports)
        errors += await applyOwnerAnswers(store, context, key, engine, check)
        await engine.tick()
        await files.whenIdle()
      } finally {
        await engine.settle()
        engine.dispose()
      }
      errors += await publishOwnerRequests(store, context, key, check)
      errors += await refreshSessions(store, context, key)
      errors += await deliverAlerts(store, key, context, lease)
    } finally {
      store.close()
    }
  }
  const checkpoint = { offset: keys.length ? (offset + 1) % keys.length : 0, errors }
  await context.jobs.checkpoint({
    lease,
    status: 'queued',
    checkpoint,
    dueAt: Date.now() + (canRun ? Math.max(1000, Math.floor(10000 / keys.length)) : 60000)
  })
  return checkpoint
}
