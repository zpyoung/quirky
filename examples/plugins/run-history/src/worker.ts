import { definePlugin } from '@quirky/plugin-sdk'

function cursor(input: unknown) {
  if (input && typeof input === 'object' && 'cursor' in input && typeof input.cursor === 'string') {
    return input.cursor
  }
  return undefined
}

export default definePlugin({
  prepare(registry) {
    registry.command('history.list', (ctx, input) =>
      ctx.pipelines.runs.list({ limit: 25, cursor: cursor(input) })
    )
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
