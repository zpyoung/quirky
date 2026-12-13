import { definePlugin } from '@quirky/plugin-sdk'

function cursor(input: unknown) {
  if (input && typeof input === 'object' && 'cursor' in input && typeof input.cursor === 'string') {
    return input.cursor
  }
  return undefined
}

export default definePlugin({
  prepare(registry) {
    registry.command('history.filter', (ctx) => ctx.storage.get('status'))
    registry.command('history.save', async (ctx, input) => {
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
