import { definePlugin } from '@quirky/plugin-sdk'

export default definePlugin({
  prepare(registry) {
    registry.command('ask', (context, input) =>
      context.requests.send({
        pluginKey: 'quirky.ownership',
        name: 'lookup',
        version: 1,
        projectKey: 'folder:notes',
        input: { ...Object(input) }
      })
    )
  }
})
