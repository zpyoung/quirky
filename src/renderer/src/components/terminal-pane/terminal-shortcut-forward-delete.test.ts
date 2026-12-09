import { describe, expect, it } from 'vitest'
import { resolveTerminalShortcutAction } from './terminal-shortcut-policy'

const altDelete = {
  key: 'Delete',
  code: 'Delete',
  metaKey: false,
  ctrlKey: false,
  altKey: true,
  shiftKey: false
}

function resolve(options: { kittyFlags?: number; nonAgentFullScreen?: boolean }) {
  return resolveTerminalShortcutAction(
    altDelete,
    true,
    'false',
    0,
    false,
    undefined,
    undefined,
    () => options.kittyFlags ?? 0,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => options.nonAgentFullScreen ?? false
  )
}

describe('Option + Forward-Delete', () => {
  it('sends ESC d so agents delete a word instead of the line', () => {
    expect(resolve({})).toEqual({ type: 'sendInput', data: '\x1bd' })
  })

  it('defers to xterm kitty encoding when the app negotiated it', () => {
    expect(resolve({ kittyFlags: 1 })).toBeNull()
  })

  it('keeps CSI 3;3~ for a non-agent full-screen app such as vim', () => {
    expect(resolve({ nonAgentFullScreen: true })).toBeNull()
  })
})
