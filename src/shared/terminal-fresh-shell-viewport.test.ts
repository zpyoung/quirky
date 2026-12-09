import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import {
  buildFreshShellAfterHistorySequence,
  buildFreshShellViewportSequence
} from './terminal-fresh-shell-viewport'

function writeTerminal(term: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => term.write(data, resolve))
}

function visibleLines(term: Terminal): string[] {
  const buffer = term.buffer.active
  return Array.from(
    { length: term.rows },
    (_, row) =>
      buffer
        .getLine(buffer.viewportY + row)
        ?.translateToString(true)
        .trimEnd() ?? ''
  )
}

describe('buildFreshShellViewportSequence', () => {
  it('starts on a new last row and keeps the history in view past a stale TUI scroll region', async () => {
    const term = new Terminal({ cols: 20, rows: 5, allowProposedApi: true })
    try {
      await writeTerminal(term, 'row1\r\nrow2\r\nrow3\r\nrow4\r\nrow5\x1b[2;4r\x1b[?6h\x1b[H')
      await writeTerminal(term, buildFreshShellViewportSequence(term.rows))
      await writeTerminal(term, 'PROMPT')

      expect(visibleLines(term)).toEqual(['row2', 'row3', 'row4', 'row5', 'PROMPT'])
    } finally {
      term.dispose()
    }
  })
})

describe('buildFreshShellAfterHistorySequence', () => {
  async function promptAfter(history: string): Promise<string[]> {
    const term = new Terminal({ cols: 20, rows: 6, allowProposedApi: true })
    try {
      await writeTerminal(term, history)
      await writeTerminal(term, buildFreshShellAfterHistorySequence(term))
      await writeTerminal(term, 'PROMPT')
      return visibleLines(term)
    } finally {
      term.dispose()
    }
  }

  it('puts the prompt on the row below the last recovered row', async () => {
    expect(await promptAfter('one\r\ntwo\r\n$ ')).toEqual(['one', 'two', '$', 'PROMPT', '', ''])
  })

  it('starts at the top of a blank screen', async () => {
    expect(await promptAfter('')).toEqual(['PROMPT', '', '', '', '', ''])
  })

  it('counts a styled blank row as history', async () => {
    expect(await promptAfter('one\r\n\x1b[41m    \x1b[0m')).toEqual([
      'one',
      '',
      'PROMPT',
      '',
      '',
      ''
    ])
  })
})
