import type { Context } from '@quirky/plugin-sdk'
import type { PipelineEngine } from './engine/pipeline-engine'
import type { PipelineRunStore } from './engine/run-store'
import type { WorkstreamsScopePort } from './engine/scope-port'
import { finalizeTerminalRun } from './engine/stage-transitions'
import { withinScopeSyncDeadline } from './scope-sync-deadline'
import { buildRuntimeCoordinators, type OpenedPluginContext } from './worker-providers'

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

/**
 * Applies saved Workstream answers before a run is read or advanced, so a caller just told its
 * answer was saved never sees the stage still waiting. A failed or slow sync is logged and the
 * caller answers from the saved run.
 */
export async function syncScopeEventsBeforeAnswer(
  context: Context,
  opened: OpenedPluginContext,
  projectKey: string,
  budgetMs = 5_000
): Promise<void> {
  const deadline = Date.now() + budgetMs
  const bounded: Context = {
    ...context,
    requests: {
      ...context.requests,
      send: (input) => withinScopeSyncDeadline(deadline, () => context.requests.send(input))
    }
  }
  try {
    const { runs } = opened
    const { engine, scope } = buildRuntimeCoordinators(bounded, opened)
    await syncScopeEvents(projectKey, { runs, engine, scope }, deadline)
  } catch (error) {
    console.error('Could not apply pipeline scope events before answering', projectKey, error)
  }
}
