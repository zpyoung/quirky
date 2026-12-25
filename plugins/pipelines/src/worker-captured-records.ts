import type { Context, Registry } from '@quirky/plugin-sdk'
import { listRecentRuns, resolveCapture } from './history/captured-records'
import type { OpenedPluginContext } from './worker-providers'

/** What Project Resources reads: whether a saved run or output still exists, and the last runs. */
export function registerCapturedRecordProviders(
  registry: Registry,
  deps: {
    openContextDb: (context: Context) => Promise<OpenedPluginContext>
    singleProject: (context: Context, approved: Set<string>) => string
  }
): void {
  for (const [name, read] of [
    ['provide.captures.resolve', resolveCapture],
    ['provide.runs.recent', listRecentRuns]
  ] as const) {
    registry.command(name, async (context, rawInput) => {
      const opened = await deps.openContextDb(context)
      try {
        return read(opened.runs, deps.singleProject(context, opened.approved), rawInput)
      } finally {
        opened.db.close()
      }
    })
  }
}
