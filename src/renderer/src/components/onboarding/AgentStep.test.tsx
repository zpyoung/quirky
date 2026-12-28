import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { AgentStep } from './AgentStep'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PI_BOLT_ONBOARDING_SELECTION } from './onboarding-agent-selection'

describe('AgentStep', () => {
  it('shows the collapsed fallback agents summary', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <AgentStep
          selectedAgent={null}
          onSelect={vi.fn()}
          detectedSet={new Set([getAgentCatalog()[0].id])}
          isDetecting={false}
          yoloPermissions
          onYoloPermissionsChange={vi.fn()}
        />
      </TooltipProvider>
    )

    expect(html).toContain(`Show ${getAgentCatalog().length - 1} more agents →`)
    expect(html).toContain('data-agent-grid-scroll')
    expect(html).toContain('data-slot="switch"')
    expect(html).toContain('Yolo mode')
    expect(html).not.toContain('role="radiogroup"')
  })

  it('labels the fallback agents summary as hide when expanded', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <AgentStep
          selectedAgent={getAgentCatalog()[1].id}
          onSelect={vi.fn()}
          detectedSet={new Set([getAgentCatalog()[0].id])}
          isDetecting={false}
          yoloPermissions
          onYoloPermissionsChange={vi.fn()}
        />
      </TooltipProvider>
    )

    expect(html).toContain('Hide agents')
    expect(html).not.toContain(`Show ${getAgentCatalog().length - 1} more agents →`)
  })

  it('offers Pi-Bolt as a chat pick without reading it as a missing CLI', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <AgentStep
          selectedAgent={PI_BOLT_ONBOARDING_SELECTION}
          piBoltAvailable
          onSelect={vi.fn()}
          detectedSet={new Set([getAgentCatalog()[0].id])}
          isDetecting={false}
          yoloPermissions
          onYoloPermissionsChange={vi.fn()}
        />
      </TooltipProvider>
    )

    expect(html).toContain('title="pi-bolt"')
    expect(html).toContain('aria-pressed="true"')
    expect(html).not.toContain('Install instructions')
    expect(html).not.toContain("isn't on your PATH")
  })
})
