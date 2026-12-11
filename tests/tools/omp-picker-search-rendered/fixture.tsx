import React, { useState } from 'react'
import { createRoot } from 'react-dom/client'
import AgentLaunchPicker, {
  type AgentLaunchPick
} from '../../../src/renderer/src/components/agent/AgentLaunchPicker'
import { TooltipProvider } from '../../../src/renderer/src/components/ui/tooltip'
import { setRendererUiLanguage } from '../../../src/renderer/src/i18n/i18n'
import { getAgentCatalog } from '../../../src/renderer/src/lib/agent-catalog'
import { normalizeSupportedUiLocale } from '../../../src/shared/ui-locale'
import './fixture.css'

const params = new URLSearchParams(window.location.search)
const baseline = params.get('baseline') === '1'
const locale = params.get('locale')
const empty = params.get('scenario') === 'empty'
const ssh = params.get('scenario') === 'ssh'
const agents = getAgentCatalog().map((agent) =>
  baseline && agent.id === 'omp' ? { ...agent, searchAliases: [] } : agent
)
const detectedAgents = agents.map((agent) => agent.id)
function App() {
  const [selected, setSelected] = useState<AgentLaunchPick>({
    agent: locale && !empty ? 'codex' : null
  })
  return (
    <main className="p-6 bg-background text-foreground space-y-4">
      <h1>Agent picker</h1>
      <TooltipProvider>
        <AgentLaunchPicker
          agents={agents}
          detectedAgents={empty ? [] : detectedAgents}
          target={ssh ? { kind: 'ssh', connectionId: 'fixture-only' } : null}
          defaultAgent={locale && !ssh ? 'codex' : undefined}
          allowBlankTerminal={locale !== null}
          allowChat={empty}
          ariaLabel={locale ? undefined : 'Choose agent'}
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
  void setRendererUiLanguage(normalizeSupportedUiLocale(locale ?? undefined)).then(() =>
    createRoot(root).render(<App />)
  )
}
