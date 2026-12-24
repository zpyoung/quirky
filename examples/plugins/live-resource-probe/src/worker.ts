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
    registry.command('builds.record', (_ctx, raw) => {
      const { build, step, title, status, costMicros } = fields(raw)
      return builds.record(text(build), text(step), {
        title: text(title),
        status: text(status),
        costMicros: typeof costMicros === 'number' ? costMicros : null
      })
    })
    registry.command('board.show', (ctx, input) => board.show(ctx, input))
  }
})
