import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { operationDigest } from './plugin-workflow-store'

/** Queues each job that runs whenever its plugin starts. The store ignores one it already has. */
export async function enqueueActivationJobs(
  plugin: ValidDiscoveredPlugin,
  seen: Set<string>,
  enqueue: (input: unknown) => Promise<unknown>
): Promise<void> {
  for (const job of plugin.manifest.contributes.jobs ?? []) {
    const operationId = `activate:${operationDigest([job.id, job.version])}`
    if (job.onActivation && !seen.has(operationId)) {
      await enqueue({
        operationId,
        handler: job.id,
        version: job.version,
        checkpoint: null,
        dueAt: 0
      })
      seen.add(operationId)
    }
  }
}
