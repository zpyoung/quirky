// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { fitAndFocusPanes, isWindowsUserAgent, shellEscapePath } from './pane-helpers'

describe('isWindowsUserAgent', () => {
  it('detects Windows user agents', () => {
    expect(isWindowsUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(true)
  })

  it('ignores non-Windows user agents', () => {
    expect(isWindowsUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe(false)
  })
})

describe('shellEscapePath', () => {
  it('keeps safe POSIX paths unquoted', () => {
    expect(shellEscapePath('/tmp/file.txt', 'posix')).toBe('/tmp/file.txt')
  })

  it('single-quotes POSIX paths with shell-special characters', () => {
    expect(shellEscapePath("/tmp/it's here.txt", 'posix')).toBe("'/tmp/it'\\''s here.txt'")
  })

  it('keeps safe Windows paths unquoted', () => {
    expect(shellEscapePath('C:\\Users\\quirky\\file.txt', 'windows')).toBe(
      'C:\\Users\\quirky\\file.txt'
    )
  })

  it('double-quotes Windows paths with spaces', () => {
    expect(shellEscapePath('C:\\Users\\quirky\\my file.txt', 'windows')).toBe(
      '"C:\\Users\\quirky\\my file.txt"'
    )
  })

  it('double-quotes Windows paths with cmd separators', () => {
    expect(shellEscapePath('C:\\Users\\quirky\\a&b.txt', 'windows')).toBe(
      '"C:\\Users\\quirky\\a&b.txt"'
    )
  })

  it('uses POSIX escaping for SSH drops regardless of client OS', () => {
    // A Windows client dropping into a Linux SSH worktree must produce POSIX
    // quoting, not Windows double-quotes (see docs/terminal-drop-ssh.md).
    expect(shellEscapePath("/home/u/wt/.quirky/drops/my file's $draft.txt", 'posix')).toBe(
      "'/home/u/wt/.quirky/drops/my file'\\''s $draft.txt'"
    )
  })
})

describe('fitAndFocusPanes', () => {
  const leafId = '11111111-1111-4111-8111-111111111111'

  afterEach(() => {
    document.body.replaceChildren()
  })

  function makeManager(): {
    manager: PaneManager
    terminal: { focus: ReturnType<typeof vi.fn> }
    container: HTMLDivElement
  } {
    const terminal = { focus: vi.fn() }
    const container = document.createElement('div')
    document.body.append(container)
    const pane = { leafId, terminal, container }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fitAndFocusPanes reads only these members, and the focus path reads only a pane's terminal and container.
    const manager = {
      fitAllPanes: vi.fn(),
      getActivePane: () => pane,
      getPanes: () => [pane]
    } as unknown as PaneManager
    return { manager, terminal, container }
  }

  it('fits without stealing focus from an active editable field', () => {
    const input = document.createElement('input')
    document.body.append(input)
    input.focus()
    const { manager, terminal } = makeManager()

    fitAndFocusPanes(manager)

    expect(manager.fitAllPanes).toHaveBeenCalled()
    expect(terminal.focus).not.toHaveBeenCalled()
  })

  it('does not focus the terminal while inline tab rename is mounting', () => {
    const input = document.createElement('input')
    input.dataset.tabRenameInput = 'true'
    document.body.append(input)
    const { manager, terminal } = makeManager()

    fitAndFocusPanes(manager)

    expect(manager.fitAllPanes).toHaveBeenCalled()
    expect(terminal.focus).not.toHaveBeenCalled()
  })

  it('still focuses the active terminal pane when the current focus is xterm', () => {
    const textarea = document.createElement('textarea')
    textarea.className = 'xterm-helper-textarea'
    document.body.append(textarea)
    textarea.focus()
    const { manager, terminal } = makeManager()

    fitAndFocusPanes(manager)

    expect(manager.fitAllPanes).toHaveBeenCalled()
    expect(terminal.focus).toHaveBeenCalled()
  })
  it("restores focus to the active pane's docked composer when it owns input", () => {
    const { manager, terminal, container } = makeManager()
    const dock = document.createElement('div')
    dock.dataset.terminalDock = ''
    const composer = document.createElement('div')
    composer.className = 'cm-content'
    composer.setAttribute('contenteditable', 'true')
    composer.tabIndex = 0
    dock.append(composer)
    container.append(dock)
    const paneDockOwnsFocus = vi.fn(() => true)

    fitAndFocusPanes(manager, { tabId: 'tab-1', paneDockOwnsFocus })

    expect(manager.fitAllPanes).toHaveBeenCalled()
    expect(paneDockOwnsFocus).toHaveBeenCalledWith(`tab-1:${leafId}`)
    expect(document.activeElement).toBe(composer)
    expect(terminal.focus).not.toHaveBeenCalled()
  })
})
