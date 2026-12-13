import { definePlugin } from '@quirky/plugin-sdk'

function cursor(input: unknown) {
  if (input && typeof input === 'object' && 'cursor' in input && typeof input.cursor === 'string') {
    return input.cursor
  }
  return undefined
}

export default definePlugin({
  prepare(registry) {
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
          view.scroll > 10000000
        ) {
          throw new Error('Invalid view')
        }
        await ctx.storage.set('view', { version: 1, selected: view.selected, scroll: view.scroll })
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
    registry.command('history.list', (ctx, input) => {
      const status = input && typeof input === 'object' && 'status' in input ? input.status : null
      const filter =
        status === 'running' || status === 'completed' || status === 'stopped'
          ? ({ status } as const)
          : {}
      return ctx.pipelines.runs.list({ limit: 25, ...filter, cursor: cursor(input) })
    })
    registry.command('history.get', (ctx, input) => {
      if (
        !input ||
        typeof input !== 'object' ||
        !('runId' in input) ||
        typeof input.runId !== 'string'
      ) {
        throw new Error('Choose a run to inspect')
      }
      return ctx.pipelines.runs.get({ runId: input.runId, cursor: cursor(input) })
    })
    registry.on('pipeline.run.changed', async (ctx, { runId }) => {
      await ctx.panels.publish('history.invalidated', { runId })
    })
  }
})
