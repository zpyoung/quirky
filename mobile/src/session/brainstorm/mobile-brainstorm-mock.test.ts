import { describe, expect, it } from 'vitest'
import { buildBrainstormMockDocument, mockSelectionCss } from './mobile-brainstorm-mock'

const MOCK_HTML = `<body>
<div data-screen="start"><div data-state="default">a</div><div data-state="slash">b</div></div>
<div data-screen="chat"><div data-state="default">c</div><div data-state="paused">d</div></div>
</body>`

function mockSelectionStyle(documentHtml: string): string {
  const styles = [...documentHtml.matchAll(/<style>([^<]*)<\/style>/g)].map((match) => match[1])
  return styles.at(-1) ?? ''
}

describe('mockSelectionCss', () => {
  it('shows the chosen screen and hides every other', () => {
    const css = mockSelectionCss('chat', 'paused')
    expect(css).toContain('[data-screen]:not([data-screen="chat"]){display:none!important}')
    expect(css).toContain('[data-screen="chat"]{display:block!important}')
  })

  it('hides every direct state but the chosen one', () => {
    expect(mockSelectionCss('chat', 'paused')).toContain(
      '[data-screen="chat"]>[data-state]:not([data-state="paused"]){display:none!important}'
    )
  })

  it('shows the first state when none is chosen', () => {
    expect(mockSelectionCss('chat', null)).toContain(
      '[data-screen="chat"]>[data-state]~[data-state]{display:none!important}'
    )
  })

  it('selects nothing without a screen', () => {
    expect(mockSelectionCss(null, 'paused')).toBe('')
  })

  it('keeps an id that could break out of a selector out of the css', () => {
    expect(mockSelectionCss('a"]{x', null)).toBe('')
    expect(mockSelectionCss('chat', 'a"]{x')).not.toContain('a"]')
  })
})

describe('buildBrainstormMockDocument', () => {
  it('appends the selection after the mock so it outranks the mock own display rules', () => {
    const document = buildBrainstormMockDocument({
      html: MOCK_HTML,
      screenId: 'chat',
      stateId: 'paused'
    })
    expect(document.indexOf(MOCK_HTML)).toBeGreaterThan(-1)
    expect(document.indexOf(mockSelectionCss('chat', 'paused'))).toBeGreaterThan(
      document.indexOf(MOCK_HTML)
    )
    expect(mockSelectionStyle(document)).toBe(mockSelectionCss('chat', 'paused'))
  })

  it('adds no script of its own to the selection, so it works where scripts are blocked', () => {
    const document = buildBrainstormMockDocument({
      html: MOCK_HTML,
      screenId: 'chat',
      stateId: 'paused'
    })
    const afterMock = document.slice(document.indexOf(MOCK_HTML) + MOCK_HTML.length)
    expect(afterMock).not.toMatch(/<script/i)
    expect(afterMock).not.toContain('location')
    expect(document).not.toContain('location.hash')
  })

  it('leaves the mock untouched when no screen is chosen', () => {
    const document = buildBrainstormMockDocument({
      html: MOCK_HTML,
      screenId: null,
      stateId: null
    })
    expect(document.endsWith(MOCK_HTML)).toBe(true)
  })
})
