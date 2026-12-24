import type { PipelineEngine } from './engine/pipeline-engine'
import type { PipelineRunStore } from './engine/run-store'
import type { WorkstreamsScopePort } from './engine/scope-port'
import { finalizeTerminalRun } from './engine/stage-transitions'

/** Delivers saved Workstream answers and lifecycle events without replaying the whole feed. */
export async function syncScopeEvents(
  projectKey: string,
  deps: { runs: PipelineRunStore; engine: PipelineEngine; scope: WorkstreamsScopePort },
  deadline: number
): Promise<void> {
  for (const run of deps.runs.listPendingFinalizations(projectKey)) {
    if (Date.now() >= deadline) {
      return
    }
    await finalizeTerminalRun(
      deps.scope,
      run,
      run.status === 'completed'
        ? 'finished'
        : run.oneOff?.outcome === 'worktree-removed'
          ? 'worktree-removed'
          : 'stopped',
      deps.runs
    )
  }
  const operationId = 'scope-events'
  const kind = 'scope.events.cursor'
  let cursor =
    deps.runs.getReceipt<{ cursor: string }>(projectKey, operationId, kind)?.result?.cursor ??
    undefined
  while (Date.now() < deadline) {
    const previousCursor = cursor
    const page = await deps.scope.changes(projectKey, { cursor, limit: 100 })
    for (const event of page.events) {
      await deps.engine.handleScopeEvent(projectKey, event)
      deps.runs.saveReceipt(
        projectKey,
        operationId,
        kind,
        'committed',
        {},
        { cursor: event.cursor },
        Date.now()
      )
      cursor = event.cursor
      if (Date.now() >= deadline) {
        return
      }
    }
    if (page.events.length === 0 || !page.cursor || page.cursor === previousCursor) {
      return
    }
    cursor = page.cursor
  }
}
