import { describe, expect, it, vi } from 'vitest'

import { executeTerminalPastePlan } from './terminal-paste-executor'
import { planTerminalPasteWithYield } from './terminal-paste-coordinator'
import type { TerminalPasteTarget } from './terminal-paste-model'

function terminalTarget(): TerminalPasteTarget {
  return {
    kind: 'terminal',
    paneId: 1,
    leafId: 'leaf-1',
    ptyId: 'pty-1',
    runtime: {
      platform: 'darwin',
      runtimeKey: 'local:darwin',
      kind: 'local'
    }
  }
}

describe('terminal paste multiline policy', () => {
  it('uses coordinator metadata to bracket only multiline paste text', async () => {
    const pasteText = vi.fn()
    const multilinePlan = await planTerminalPasteWithYield({
      text: 'one\r\ntwo',
      source: 'keyboard',
      target: terminalTarget(),
      forceBracketedPasteForMultiline: true
    })
    const singleLinePlan = await planTerminalPasteWithYield({
      text: 'one',
      source: 'keyboard',
      target: terminalTarget(),
      forceBracketedPasteForMultiline: true
    })

    await executeTerminalPastePlan(multilinePlan, {
      pasteText,
      isTargetCurrent: () => true
    })
    await executeTerminalPastePlan(singleLinePlan, {
      pasteText,
      isTargetCurrent: () => true
    })

    expect(multilinePlan.mode).toBe('bracketed-terminal')
    expect(singleLinePlan.mode).toBe('direct')
    expect(multilinePlan.newlinePolicy).toBe('terminal-cr')
    expect(singleLinePlan.newlinePolicy).toBe('preserve')
    expect(pasteText).toHaveBeenNthCalledWith(1, 'one\r\ntwo', { forceBracketedPaste: true })
    expect(pasteText).toHaveBeenNthCalledWith(2, 'one', { forceBracketedPaste: false })
  })
})
