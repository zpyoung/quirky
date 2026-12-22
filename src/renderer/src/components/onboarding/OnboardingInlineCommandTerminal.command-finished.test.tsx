// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OnboardingInlineCommandTerminal } from './OnboardingInlineCommandTerminal'
import {
  QUIRKY_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/hooks/terminal-command-finished-event'
import { PASTE_TERMINAL_TEXT_EVENT, type PasteTerminalTextDetail } from '@/constants/terminal'

const mocks = vi.hoisted(() => ({
  createTab: vi.fn(() => ({ id: 'tab-1' })),
  closeTab: vi.fn(),
  setActiveTabForWorktree: vi.fn(),
  setTabCustomTitle: vi.fn()
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      createTab: mocks.createTab,
      closeTab: mocks.closeTab,
      setActiveTabForWorktree: mocks.setActiveTabForWorktree,
      setTabCustomTitle: mocks.setTabCustomTitle
    })
}))

vi.mock('@/components/terminal-pane/TerminalPane', () => ({
  default: (props: { tabId: string }) => (
    <div data-testid="terminal-pane" data-terminal-tab-id={props.tabId}>
      <div data-pty-id="pty-1" />
      <div className="xterm-rows">$</div>
    </div>
  )
}))

vi.mock('@/lib/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: vi.fn()
}))

function dispatchCommandFinished(worktreeId: string, exitCode: number | null): void {
  window.dispatchEvent(
    new CustomEvent<TerminalCommandFinishedEventDetail>(QUIRKY_TERMINAL_COMMAND_FINISHED_EVENT, {
      detail: { worktreeId, exitCode }
    })
  )
}

let root: Root | null = null
let container: HTMLDivElement | null = null

describe('OnboardingInlineCommandTerminal command-finished forwarding', () => {
  beforeEach(() => {
    mocks.createTab.mockClear()
    mocks.closeTab.mockClear()
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: {
        app: {
          getFloatingTerminalCwd: vi.fn(async () => '/tmp')
        }
      }
    })
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
    }
    root = null
    container?.remove()
    container = null
    Reflect.deleteProperty(window, 'api')
    vi.useRealTimers()
  })

  it('pastes the command once per tab, and again when the command changes', async () => {
    vi.useFakeTimers()
    mocks.createTab.mockReturnValue({ id: 'tab-1' })
    const pasted: PasteTerminalTextDetail[] = []
    const handlePaste = (event: Event): void => {
      pasted.push((event as CustomEvent<PasteTerminalTextDetail>).detail)
    }
    const render = async (command: string): Promise<void> => {
      await act(async () => {
        root?.render(
          <OnboardingInlineCommandTerminal
            command={command}
            title="Skill setup"
            ariaLabel="Skill setup terminal"
          />
        )
      })
      await act(async () => {})
      await act(async () => {
        vi.advanceTimersByTime(250)
      })
    }
    window.addEventListener(PASTE_TERMINAL_TEXT_EVENT, handlePaste)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    try {
      await render('npx skills add orchestration')
      await render('npx skills add orchestration')
      expect(pasted).toEqual([{ tabId: 'tab-1', text: 'npx skills add orchestration' }])

      await render('npx skills add linear')
      expect(pasted).toHaveLength(2)
      expect(pasted[1]).toEqual({ tabId: 'tab-1', text: 'npx skills add linear' })
    } finally {
      window.removeEventListener(PASTE_TERMINAL_TEXT_EVENT, handlePaste)
    }
  })

  it('forwards exit codes only for its own branded worktree id', async () => {
    const onCommandFinished = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(
        <OnboardingInlineCommandTerminal
          command="npx skills add --skill orchestration --global"
          title="Skill setup"
          ariaLabel="Skill setup terminal"
          worktreeId="settings-orchestration-skill-terminal"
          onCommandFinished={onCommandFinished}
        />
      )
    })
    await act(async () => {})

    await act(async () => {
      dispatchCommandFinished('some-other-worktree', 1)
    })
    expect(onCommandFinished).not.toHaveBeenCalled()

    // Why unbranded-miss matters: pty-connection dispatches the BRANDED id;
    // matching the raw panel id would silently never fire in production.
    await act(async () => {
      dispatchCommandFinished('settings-orchestration-skill-terminal', 1)
    })
    expect(onCommandFinished).not.toHaveBeenCalled()

    await act(async () => {
      dispatchCommandFinished('ephemeral-setup-terminal:settings-orchestration-skill-terminal', 1)
    })
    expect(onCommandFinished).toHaveBeenCalledWith(1)

    await act(async () => {
      dispatchCommandFinished(
        'ephemeral-setup-terminal:settings-orchestration-skill-terminal',
        null
      )
    })
    expect(onCommandFinished).toHaveBeenLastCalledWith(null)
  })
})
