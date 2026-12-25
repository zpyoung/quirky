import type { Context, Registry } from '@quirky/plugin-sdk'
import { readResourceRequest } from '@quirky/plugin-sdk/live-resources'
import { readLiveRun } from './history/live-run-frames'
import { LIVE_RUN_TYPES, liveStageKey, type LiveRunType } from './history/live-run-records'
import type { RunLiveChange } from './store/run-live-positions'
import type { OpenedPluginContext } from './worker-providers'

/** The resources that a commit changed. A change that is only about cost never names `run-status`. */
function changedResources({ runId, ordinal, hasProgress }: RunLiveChange) {
  const resources: { type: LiveRunType; key: string }[] = [{ type: 'run', key: runId }]
  if (hasProgress) {
    resources.push({ type: 'run-status', key: runId })
  }
  if (ordinal !== null) {
    resources.push({ type: 'run-stage', key: liveStageKey(runId, ordinal) })
  }
  return resources
}

/**
 * Asks the host to read the changed runs again. It sends at once, because the host takes no calls
 * from a command that has ended. A lost call only delays readers until the host's next own read.
 */
export function reportRunChanges(
  context: { liveResources: Pick<Context['liveResources'], 'changed'> },
  changes: readonly RunLiveChange[]
): void {
  const signals = new Map(
    changes.flatMap((change) =>
      changedResources(change).map(({ type, key }) => {
        const { projectKey } = change
        return [JSON.stringify([projectKey, type, key]), { projectKey, type, key }] as const
      })
    )
  )
  for (const signal of signals.values()) {
    const send = async () => context.liveResources.changed(signal)
    send().catch(() => {})
  }
}

export function registerLiveRunCommands(
  registry: Registry,
  deps: {
    openContextDb: (context: Context) => Promise<OpenedPluginContext>
    /** The one project the host checked for this read. */
    singleProject: (context: Context, approved: Set<string>) => string
  }
): void {
  for (const type of LIVE_RUN_TYPES) {
    registry.command(`live.${type}`, async (context, rawInput) => {
      const request = readResourceRequest(rawInput)
      if (request.type !== type) {
        throw new Error('invalid_resource_request')
      }
      const opened = await deps.openContextDb(context)
      try {
        const projectKey = deps.singleProject(context, opened.approved)
        return readLiveRun(opened.db, opened.history, projectKey, { ...request, type })
      } finally {
        opened.db.close()
      }
    })
  }
}
