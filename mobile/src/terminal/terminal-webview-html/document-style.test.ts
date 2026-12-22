import { describe, expect, it } from 'vitest'
import { documentLevelRules, scopeStyleToHost } from '../../style-scoping/document-style-scoping'
import { XTERM_ENGINE_CSS } from '../terminal-webview-engine-css.generated'
import {
  TERMINAL_DOCUMENT_ELEMENT_STYLE,
  TERMINAL_DOCUMENT_ROOT_STYLE,
  TERMINAL_DOCUMENT_STYLE
} from './document-style'

// The sheet says `*`, `html` and `body` because a WebView owns its page. The React Native Web page
// does not, so it takes only the element half, with every selector held under the terminal's host.
const PREFIX = '.quirky-terminal-document-host'

function selectorsOf(css: string): string[] {
  return [...css.matchAll(/(?:^|\})\s*([^{}]+)\{/g)].flatMap((match) =>
    match[1]!.split(',').map((one) => one.trim())
  )
}

describe('the terminal document stylesheet', () => {
  it('splits into two halves that still compose the sheet the WebView carries', () => {
    expect(TERMINAL_DOCUMENT_STYLE).toBe(
      `${TERMINAL_DOCUMENT_ROOT_STYLE}\n${TERMINAL_DOCUMENT_ELEMENT_STYLE}`
    )
  })

  it('keeps every document-level rule out of the half the page takes', () => {
    expect(documentLevelRules(TERMINAL_DOCUMENT_ROOT_STYLE)).toEqual(['*', 'html, body'])
    expect(documentLevelRules(TERMINAL_DOCUMENT_ELEMENT_STYLE)).toEqual([])
  })

  it('holds every selector of both injected sheets under the host', () => {
    for (const sheet of [TERMINAL_DOCUMENT_ELEMENT_STYLE, XTERM_ENGINE_CSS]) {
      const scoped = scopeStyleToHost(sheet, PREFIX)
      const selectors = selectorsOf(scoped)
      expect(selectors.length).toBeGreaterThan(0)
      expect(selectors.filter((one) => !one.startsWith(`${PREFIX} `))).toEqual([])
    }
  })

  it('drops a document-level rule rather than prefixing it', () => {
    const scoped = scopeStyleToHost(TERMINAL_DOCUMENT_ROOT_STYLE, PREFIX)
    expect(scoped.trim()).toBe('')
  })

  it('paints the selection handles and menu in graphite and teal', () => {
    const sheet = TERMINAL_DOCUMENT_ELEMENT_STYLE
    expect(sheet).toContain('background: #5fd0d6')
    expect(sheet).toContain('background: #22242b')
    expect(sheet).toContain('color: #eceef2')
    expect(sheet).toContain('button:active { background: rgba(95, 208, 214, 0.16)')
    expect(sheet).toContain('border-left: 1px solid #24262c')
    for (const tokyoNight of ['#7aa2f7', '#c0caf5', '#2a2f4a', '#414868']) {
      expect(sheet).not.toContain(tokyoNight)
    }
  })
})
