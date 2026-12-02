import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChatProviderIcon } from './agent-catalog'

describe('ChatProviderIcon', () => {
  it('draws the Chat glyph with the engine icon as a corner badge', () => {
    const markup = renderToStaticMarkup(<ChatProviderIcon engine="codex" size={14} />)

    expect(markup).toContain('data-chat-provider-icon="codex"')
    expect(markup).toContain('lucide-messages-square')
    expect(markup).toContain('data-chat-engine-badge="codex"')
  })

  it('badges an engine the terminal catalog has no icon for with its initial', () => {
    const markup = renderToStaticMarkup(<ChatProviderIcon engine="zebra-agent" />)

    expect(markup).toContain('data-chat-engine-badge="zebra-agent"')
    expect(markup).toContain('>Z<')
  })

  it('draws the glyph alone while the engine is unknown', () => {
    const markup = renderToStaticMarkup(<ChatProviderIcon engine={null} />)

    expect(markup).toContain('data-chat-provider-icon="unknown"')
    expect(markup).not.toContain('data-chat-engine-badge')
  })
})
