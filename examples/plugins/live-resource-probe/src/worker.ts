import { definePlugin } from '@quirky/plugin-sdk'
import { readResourceRequest } from '@quirky/plugin-sdk/live-resources'
import { Board } from './board.ts'
import { Builds } from './builds.ts'
import { fields, text } from './command-input.ts'

export default definePlugin({
  prepare(registry) {
    const builds = new Builds()
    const board = new Board()
    registry.command('live.build', (_ctx, input) => builds.read(readResourceRequest(input)))
    registry.command('builds.record', async (ctx, raw) => {
      const { projectKey, build, step, title, status, costMicros } = fields(raw)
      const key = text(build)
      const revision = builds.record(key, text(step), {
        title: text(title),
        status: text(status),
        costMicros: typeof costMicros === 'number' ? costMicros : null
      })
      // After the write, so a read that this starts always sees it.
      await ctx.liveResources.changed({ projectKey: text(projectKey), type: 'build', key })
      return revision
    })
    registry.command('board.show', (ctx, input) => board.show(ctx, input))
    registry.command('board.follow', (ctx, input) => board.follow(ctx, input))
    registry.command('board.stop', (ctx, input) => board.stop(ctx, input))
  }
})
