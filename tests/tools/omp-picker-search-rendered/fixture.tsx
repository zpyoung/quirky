import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import AgentLaunchPicker, {
  type AgentLaunchPick
} from '../../../src/renderer/src/components/agent/AgentLaunchPicker'
import { TooltipProvider } from '../../../src/renderer/src/components/ui/tooltip'
import { getAgentCatalog } from '../../../src/renderer/src/lib/agent-catalog'
import './fixture.css'
const baseline = new URLSearchParams(window.location.search).get('baseline') === '1'
const agents = getAgentCatalog().map((agent) =>
  baseline && agent.id === 'omp' ? { ...agent, searchAliases: [] } : agent
)
const detectedAgents = agents.map((agent) => agent.id)
function App() {
  const [selected, setSelected] = useState<AgentLaunchPick>({ agent: null })
  return (
    <main className="p-6 bg-background text-foreground space-y-4">
      <h1>Agent picker</h1>
      <TooltipProvider>
        <AgentLaunchPicker
          agents={agents}
          detectedAgents={detectedAgents}
          target={null}
          ariaLabel="Choose agent"
          value={selected}
          onValueChange={setSelected}
        />
      </TooltipProvider>
      <p>Selected agent: {selected.agent ?? 'none'}</p>
    </main>
  )
}
const root = document.getElementById('root')
if (root) {
  createRoot(root).render(<App />)
}
