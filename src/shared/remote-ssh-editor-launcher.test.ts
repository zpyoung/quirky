import { describe, expect, it } from 'vitest'
import { getRemoteSshEditorKind, isRemoteSshEditorCommand } from './remote-ssh-editor-launcher'

describe('remote SSH editor launcher capability', () => {
  it.each([
    'code',
    'code-insiders',
    'cursor',
    'zed',
    '/usr/local/bin/code',
    '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
    '/Applications/Cursor.app/Contents/Resources/app/bin/cursor',
    '/Applications/Zed.app/Contents/MacOS/cli'
  ])('recognizes a safe configured launcher: %s', (command) => {
    expect(isRemoteSshEditorCommand(command)).toBe(true)
  })

  it.each(['subl', 'code --reuse-window', 'zed --new', 'open -a "Visual Studio Code"'])(
    'rejects an unsupported or compound command: %s',
    (command) => {
      expect(isRemoteSshEditorCommand(command)).toBe(false)
    }
  )

  it('routes Cursor through Remote-SSH arguments and Zed through its SSH URL', () => {
    expect(getRemoteSshEditorKind('/usr/local/bin/code-insiders')).toBe('vscode-remote')
    expect(getRemoteSshEditorKind('/usr/local/bin/cursor')).toBe('vscode-remote')
    expect(getRemoteSshEditorKind('/Applications/Zed Preview.app/Contents/MacOS/cli')).toBe('zed')
    expect(getRemoteSshEditorKind('/usr/bin/subl')).toBeNull()
  })
})
