import { definePlugin, type Context } from '@quirky/plugin-sdk'
import { forPairedDevice } from '@quirky/plugin-sdk/paired-text'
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

function isReadable({ invocation }: Context, view: unknown): boolean {
  const project = view && typeof view === 'object' && 'project' in view ? view.project : undefined
  return typeof project !== 'string' || !invocation || invocation.projectKeys.includes(project)
}

/** A check's output, a branch or a workspace ID can name a path on the host. */
function forCaller(read: (ctx: Context, input: unknown) => Promise<unknown>) {
  return async (ctx: Context, input: unknown) => {
    const answer = await read(ctx, input)
    return ctx.invocation?.kind === 'paired-device' ? forPairedDevice(answer) : answer
  }
}

export default definePlugin({
  prepare(registry) {
    registry.command('history.projects', async (ctx) => {
      const catalog = await ctx.projects.catalog()
      const approved = catalog.approved.filter(
        (key) => ctx.invocation?.projectKeys.includes(key) ?? true
      )
      return {
        approved,
        projects: catalog.projects
          .filter(({ id }) => approved.includes(`project:${id}`))
          .map(({ id, displayName }) => ({ id, displayName })),
        folders: catalog.folders
          .filter(({ id }) => approved.includes(`folder:${id}`))
          .map(({ id, name }) => ({ id, name }))
      }
    })
    registry.command('history.filter', async (ctx) => {
      const [filter, view, live] = await Promise.all([
        ctx.storage.get('status'),
        ctx.storage.get('view'),
        ctx.storage.get('live')
      ])
      return {
        ...filter,
        // The plugin can lose the project the view was saved in.
        view: isReadable(ctx, view.value) ? view.value : null,
        live: live.value === true
      }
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
      if (input && typeof input === 'object' && 'live' in input) {
        if (typeof input.live !== 'boolean') {
          throw new Error('Invalid live preference')
        }
        await ctx.storage.set('live', input.live)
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
    registry.command('panel.list', forCaller(listRuns))
    registry.command('panel.get', forCaller(getRun))
    registry.command('panel.changes', forCaller(readChanges))
    registry.command(
      'panel.follow',
      forCaller((ctx, input) => followRun(ctx, projectKey(ctx, input), input))
    )
    registry.command(
      'panel.stages',
      forCaller((ctx, input) => readStages(ctx, projectKey(ctx, input), input))
    )
    registry.command(
      'tools.dispatch',
      forCaller((ctx, input) => runAgentTool(ctx, projectKey(ctx, input), input))
    )
    registry.command('provide.captures.resolve', resolveViewReference)
    registry.command('panel.unfollow', (ctx, input) =>
      unfollowRun(ctx, projectKey(ctx, input), input)
    )
  }
})
