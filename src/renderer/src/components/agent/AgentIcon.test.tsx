import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { getAgentCatalog, AgentIcon } from '@/lib/agent-catalog'
import { AGENT_FAVICON_ASSETS } from '@/lib/agent-favicon-assets'
import { isTuiAgent } from '../../../../shared/tui-agent-config'

describe('AgentIcon', () => {
  it('uses the bundled OpenClaude favicon crop instead of Claude or GitHub artwork', () => {
    const markup = renderToStaticMarkup(<AgentIcon agent="openclaude" />)
    expect(markup).toContain('/resources/openclaude-logo.png')
    expect(markup).toContain('<img')
    expect(markup).not.toContain('https://github.com/Gitlawb.png')
    expect(markup).not.toContain('<svg')
  })

  it('uses the official OpenCode SVG mark instead of a remote favicon', () => {
    const markup = renderToStaticMarkup(<AgentIcon agent="opencode" />)
    expect(markup).toContain('<svg')
    expect(markup).toContain('viewBox="0 0 512 512"')
    expect(markup).not.toContain('/resources/opencode.webp')
    expect(markup).not.toContain('https://www.google.com/s2/favicons')
    expect(markup).not.toContain('<img')
  })

  it('uses the bundled DeepSeek whale for observed DeepSeek Build sessions without adding it to the launch catalog', () => {
    const markup = renderToStaticMarkup(<AgentIcon agent="dsb" />)
    expect(markup).toContain(AGENT_FAVICON_ASSETS.dsh)
    expect(getAgentCatalog().map((agent) => agent.id)).not.toContain('dsb')
  })

  it('renders bundled favicons for favicon-domain agents instead of the remote Google service', () => {
    for (const agent of Object.keys(AGENT_FAVICON_ASSETS).filter(isTuiAgent)) {
      const markup = renderToStaticMarkup(<AgentIcon agent={agent} />)
      const iconName = agent === 'qoder-cn' ? 'qoder' : agent
      expect(markup).toContain(`/shared/agent-icons/${iconName}.png`)
      expect(markup).not.toContain('https://www.google.com/s2/favicons')
    }
  })
})
