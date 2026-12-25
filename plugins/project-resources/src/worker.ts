import { definePlugin } from '@quirky/plugin-sdk'
import { associationProvider } from './association-provider'
import { listApprovedProjects } from './approved-projects'
import { homeSidebar } from './home-commands'
import { resourceCommands } from './resource-commands'

let generation = 0

export default definePlugin({
  prepare(registry) {
    const activation = ++generation
    const checkGeneration = () => {
      if (activation !== generation) {
        throw new Error('stale_generation')
      }
    }
    registry.command('slot.open', () => ({ panelId: 'resources' }))
    registry.command('panel.projects', listApprovedProjects)
    registry.command('home.sidebar', (context) => homeSidebar(context, checkGeneration))
    for (const [id, run] of Object.entries({ ...resourceCommands, ...associationProvider })) {
      registry.command(id, (context, input) => run(context, input, checkGeneration))
    }
  },
  dispose() {
    generation += 1
  }
})
