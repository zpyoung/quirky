import type { Context, Registry } from '@quirky/plugin-sdk'
import { readDerivationRequest, readResourceRequest } from '@quirky/plugin-sdk/live-resources'
import { RECENT_RUNS_KEY } from './history/live-recent-runs'
import { readLiveRun } from './history/live-run-frames'
import {
  LIVE_RUN_TYPES,
  liveStageKey,
  liveStagePages,
  type LiveRunType
} from './history/live-run-records'
import { deriveRunDelivery, RUN_DELIVERY_TYPE } from './history/run-delivery'
import type { RunHistoryStore } from './history/run-history'
import type { RunLiveChange } from './store/run-live-positions'
import type { PipelinesDb } from './store/pipelines-db'

/** The resources that a commit changed. One kind of change never names a type without its data. */
function changedResources({ runId, ordinal, items, hasProgress, hasCost }: RunLiveChange) {
  const resources: { type: LiveRunType; key: string }[] = [{ type: 'run', key: runId }]
  if (hasProgress) {
    resources.push(
      { type: 'run-status', key: runId },
      { type: 'run-verification', key: runId },
      { type: 'recent-runs', key: RECENT_RUNS_KEY }
    )
  }
  if (hasCost) {
    resources.push({ type: 'run-cost', key: runId })
  }
  if (ordinal !== null) {
    for (let page = 0; page < liveStagePages(items ?? 0); page += 1) {
      resources.push({ type: 'run-stage', key: liveStageKey(runId, ordinal, page) })
    }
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
    openContextDb: (context: Context) => Promise<{
      db: PipelinesDb
      history: RunHistoryStore
      approved: Set<string>
    }>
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
  registry.command(`live.${RUN_DELIVERY_TYPE}`, async (_context, rawInput) => {
    const request = readDerivationRequest(rawInput)
    if (request.type !== RUN_DELIVERY_TYPE) {
      throw new Error('invalid_resource_request')
    }
    return deriveRunDelivery(request)
  })
}
