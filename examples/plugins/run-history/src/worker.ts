import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { runAgentTool } from './agent-tools.ts'
import { followRun, readStages, unfollowRun } from './run-following.ts'
import { resolveViewReference } from './saved-view-references.ts'

function cursor(input: unknown) {
  if (input && typeof input === 'object' && 'cursor' in input && typeof input.cursor === 'string') {
    return input.cursor
  }
  return undefined
}

function projectKey(ctx: Context, input: unknown): string {
  const fromInput =
    input &&
    typeof input === 'object' &&
    'projectKey' in input &&
    typeof input.projectKey === 'string'
      ? input.projectKey
      : ctx.invocation?.projectKeys[0]
  if (!fromInput || !ctx.invocation?.projectKeys.includes(fromInput)) {
    throw new Error('scope_denied')
  }
  return fromInput
}

export default definePlugin({
  prepare(registry) {
    registry.command('history.projects', async (ctx) => {
      const catalog = await ctx.projects.catalog()
      const { approved, projects, folders } = catalog
      return { approved, projects, folders }
    })
    registry.command('history.filter', async (ctx) => {
      const [filter, view] = await Promise.all([ctx.storage.get('status'), ctx.storage.get('view')])
      return { ...filter, view: view.value }
    })
    registry.command('history.save', async (ctx, input) => {
      if (input && typeof input === 'object' && 'view' in input) {
        const view = input.view
        if (
          !view ||
          typeof view !== 'object' ||
          !('version' in view) ||
          view.version !== 1 ||
          !('selected' in view) ||
          typeof view.selected !== 'string' ||
          view.selected.length > 256 ||
          !('scroll' in view) ||
          typeof view.scroll !== 'number' ||
          !Number.isSafeInteger(view.scroll) ||
          view.scroll < 0 ||
          view.scroll > 10000000 ||
          ('project' in view && (typeof view.project !== 'string' || view.project.length > 512))
        ) {
          throw new Error('Invalid view')
        }
        await ctx.storage.set('view', {
          version: 1,
          selected: view.selected,
          scroll: view.scroll,
          ...('project' in view ? { project: view.project } : {})
        })
      }
      if (input && typeof input === 'object' && 'status' in input) {
        const { status } = input
        if (
          status !== '' &&
          status !== 'running' &&
          status !== 'completed' &&
          status !== 'stopped'
        ) {
          throw new Error('Unknown status')
        }
        await ctx.storage.set('status', status)
      }
      return ctx.storage.get('status')
    })
    const listRuns = async (ctx: Context, input: unknown) => {
      const key = projectKey(ctx, input)
      const status = input && typeof input === 'object' && 'status' in input ? input.status : null
      const filter =
        status === 'running' || status === 'completed' || status === 'stopped' ? { status } : {}
      const res = await ctx.requests.send({
        pluginKey: 'quirky.pipelines',
        name: 'runs.list',
        version: 1,
        projectKey: key,
        input: { limit: 25, ...filter, ...(cursor(input) ? { cursor: cursor(input) } : {}) }
      })
      if (!res.available) {
        return { runs: [], cursor: null, coverage: 'degraded', unavailableReason: res.reason }
      }
      return res.result
    }
    const getRun = async (ctx: Context, input: unknown) => {
      const key = projectKey(ctx, input)
      if (
        !input ||
        typeof input !== 'object' ||
        !('runId' in input) ||
        typeof input.runId !== 'string'
      ) {
        throw new Error('Choose a run to inspect')
      }
      const res = await ctx.requests.send({
        pluginKey: 'quirky.pipelines',
        name: 'runs.get',
        version: 1,
        projectKey: key,
        input: { runId: input.runId, ...(cursor(input) ? { cursor: cursor(input) } : {}) }
      })
      if (!res.available) {
        throw new Error(`Pipelines provider unavailable: ${res.reason}`)
      }
      return res.result
    }
    const readChanges = async (ctx: Context, input: unknown) => {
      const key = projectKey(ctx, input)
      const res = await ctx.requests.send({
        pluginKey: 'quirky.pipelines',
        name: 'runs.changes',
        version: 1,
        projectKey: key,
        input: { limit: 50, ...(cursor(input) ? { cursor: cursor(input) } : {}) }
      })
      if (!res.available) {
        return { events: [], cursor: null, unavailableReason: res.reason }
      }
      return res.result
    }
    registry.command('history.list', listRuns)
    registry.command('history.get', getRun)
    registry.command('history.changes', readChanges)
    registry.command('panel.list', listRuns)
    registry.command('panel.get', getRun)
    registry.command('panel.changes', readChanges)
    registry.command('panel.follow', (ctx, input) => followRun(ctx, projectKey(ctx, input), input))
    registry.command('panel.stages', (ctx, input) => readStages(ctx, projectKey(ctx, input), input))
    registry.command('tools.dispatch', (ctx, input) =>
      runAgentTool(ctx, projectKey(ctx, input), input)
    )
    registry.command('provide.captures.resolve', resolveViewReference)
    registry.command('panel.unfollow', (ctx, input) =>
      unfollowRun(ctx, projectKey(ctx, input), input)
    )
  }
})
