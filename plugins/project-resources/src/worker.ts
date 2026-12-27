import { definePlugin } from '@quirky/plugin-sdk'
import { agentManifestProvider, applyProposal } from './agent-resource-commands'
import { suggestionsToolsCommand } from './suggestion-tools'
import { associationProvider } from './association-provider'
import { listApprovedProjects } from './approved-projects'
import { frozenInputProvider } from './frozen-input-provider'
import { homeSidebar } from './home-commands'
import { hostReader } from './host-reader'
import { verifyLoopDraft } from './loop-draft-check'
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
    const commands = {
      ...resourceCommands,
      ...agentManifestProvider,
      ...associationProvider,
      ...frozenInputProvider,
      ...hostReader
    }
    for (const [id, run] of Object.entries(commands)) {
      registry.command(id, (context, input) => run(context, input, checkGeneration))
    }
    registry.command('provide.loops.verifyDraft', (context, input) =>
      verifyLoopDraft(context, input, checkGeneration)
    )
    const suggestionsTools = suggestionsToolsCommand(applyProposal)
    registry.command('suggestions.tools', (context, input) =>
      suggestionsTools(context, input, checkGeneration)
    )
  },
  dispose() {
    generation += 1
  }
})
