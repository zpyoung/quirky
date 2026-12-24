// @vitest-environment happy-dom

import { SearchAddon, type ISearchResultChangeEvent } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runTerminalSearchNavigation } from './terminal-keyboard-shortcut-matching'

const SEARCH_STATE = { query: 'needle', caseSensitive: false, regex: false }

describe('keyboard search navigation results', () => {
  beforeEach(() => {
    // happy-dom has no canvas text metrics; xterm measures glyphs on open().
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: xterm only reads measureText from this context.
      { measureText: () => ({ width: 10 }) } as never
    )
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('reports the match it moved to, so the find bar counter follows', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const terminal = new Terminal({ allowProposedApi: true })
    terminal.open(container)
    const searchAddon = new SearchAddon()
    terminal.loadAddon(searchAddon)
    let latest: ISearchResultChangeEvent | null = null
    searchAddon.onDidChangeResults((event) => {
      latest = event
    })
    await new Promise<void>((resolve) =>
      terminal.write('needle a\r\nneedle b\r\nneedle c\r\nneedle d\r\n', resolve)
    )
    const position = (): string => `${(latest?.resultIndex ?? -1) + 1}/${latest?.resultCount ?? 0}`
    const step = async (direction: 'next' | 'previous'): Promise<string> => {
      runTerminalSearchNavigation({ searchAddon }, direction, SEARCH_STATE)
      await new Promise((resolve) => setTimeout(resolve, 20))
      return position()
    }

    expect(await step('next')).toBe('1/4')
    expect(await step('next')).toBe('2/4')
    expect(await step('next')).toBe('3/4')
    expect(await step('previous')).toBe('2/4')
    expect(await step('previous')).toBe('1/4')
    expect(await step('previous')).toBe('4/4')
  })
})
