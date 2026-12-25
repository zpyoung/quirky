import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { operationDigest } from './plugin-workflow-store'

/** Each job that runs whenever its plugin starts and isn't queued yet, as the store takes it. */
export function unqueuedActivationJobs(plugin: ValidDiscoveredPlugin, seen: ReadonlySet<string>) {
  return (plugin.manifest.contributes.jobs ?? []).flatMap((job) => {
    const operationId = `activate:${operationDigest([job.id, job.version])}`
    return job.onActivation && !seen.has(operationId)
      ? [{ operationId, handler: job.id, version: job.version, checkpoint: null, dueAt: 0 }]
      : []
  })
}
