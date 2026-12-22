// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { createTerminalDocument } from './create-terminal-document'

// A start that throws returns no handle, so only the factory can take back the reporter and
// listeners the earlier starts installed. A missing selection menu is what provokes the throw.
const MARKUP_WITHOUT_THE_MENU =
  '<div id="terminal-container"><div id="terminal-surface"></div></div>' +
  '<div id="selection-overlay"><div id="sel-handle-start"></div>' +
  '<div id="sel-handle-end"></div></div>' +
  '<div id="scroll-indicator"><div id="scroll-thumb"></div></div>'

const MARKUP_WITH_THE_MENU = MARKUP_WITHOUT_THE_MENU.replace(
  '<div id="sel-handle-end"></div></div>',
  '<div id="sel-handle-end"></div><div id="sel-menu">' +
    '<button id="sel-menu-copy"></button><button id="sel-menu-all"></button></div></div>'
)

const hostWithoutAnEngine = () => ({
  postToHost: () => {},
  hasEngine: () => false
})

describe('the document start sequence', () => {
  it('unwinds the starts that completed when a later one throws', () => {
    document.body.innerHTML = MARKUP_WITHOUT_THE_MENU
    const previous = window.onerror
    window.onerror = null
    try {
      expect(() => createTerminalDocument(hostWithoutAnEngine())).toThrow()
      // `startHostNotify` had taken `window.onerror`; only the unwind can give it back.
      expect(window.onerror).toBe(null)
    } finally {
      window.onerror = previous
    }
  })

  it('would have installed one, so the null above is a measurement', () => {
    document.body.innerHTML = MARKUP_WITH_THE_MENU
    const previous = window.onerror
    window.onerror = null
    try {
      const started = createTerminalDocument(hostWithoutAnEngine())
      expect(window.onerror).not.toBe(null)
      started.stop()
      expect(window.onerror).toBe(null)
    } finally {
      window.onerror = previous
    }
  })
})
