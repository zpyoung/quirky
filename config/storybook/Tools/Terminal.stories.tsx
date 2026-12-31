import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useRef, useState } from 'react'
import { SearchAddon } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import { expect, fn, waitFor, within } from 'storybook/test'
import TerminalSearch from '@/components/TerminalSearch'
import { TerminalSettingsPreview } from '@/components/settings/TerminalSettingsPreview'
import { MobileDriverOverlay } from '@/components/terminal-pane/MobileDriverOverlay'
import {
  SessionRestoredBanner,
  SESSION_RESTORED_BANNER_TEXT,
  SESSION_RESUME_UNAVAILABLE_BANNER_TEXT
} from '@/components/terminal-pane/SessionRestoredBanner'
import { TerminalProcessExitOverlay } from '@/components/terminal-pane/TerminalProcessExitOverlay'
import { TerminalRemoteRuntimeReconnectBanner } from '@/components/terminal-pane/TerminalRemoteRuntimeReconnectBanner'
import { TerminalRestoringPlaceholder } from '@/components/terminal-pane/TerminalRestoringPlaceholder'
import { TerminalSleepingPaneOverlay } from '@/components/terminal-pane/TerminalSleepingPaneOverlay'
import { TerminalSshReconnectOverlay } from '@/components/terminal-pane/TerminalSshReconnectOverlay'
import { TerminalTabSplitMenuSection } from '@/components/tab-bar/TerminalTabSplitMenuSection'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT } from '@/constants/terminal'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { installTerminalApi, terminalHost, terminalOutput, terminalSettings } from './terminal-data'

type Theme = StoryEnvironment['theme']

function TerminalPreview({ theme, title = 'Terminal' }: { theme: Theme; title?: string }) {
  return (
    <TerminalSettingsPreview
      title={title}
      settings={terminalSettings}
      systemPrefersDark={theme === 'dark'}
      modeOverride={theme}
    />
  )
}

type SplitDirection = 'vertical' | 'horizontal'
const splitTabId = 'storybook-terminal-split'

function TerminalSplit({
  theme,
  initialDirection
}: {
  theme: Theme
  initialDirection: SplitDirection
}) {
  const [direction, setDirection] = useState(initialDirection)
  useEffect(() => {
    function onSplit(event: Event): void {
      const detail: unknown = event instanceof CustomEvent ? event.detail : null
      if (
        detail &&
        typeof detail === 'object' &&
        'tabId' in detail &&
        detail.tabId === splitTabId &&
        'direction' in detail &&
        (detail.direction === 'vertical' || detail.direction === 'horizontal')
      ) {
        setDirection(detail.direction)
      }
    }
    window.addEventListener(REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT, onSplit)
    return () => window.removeEventListener(REQUEST_ACTIVE_TERMINAL_PANE_SPLIT_EVENT, onSplit)
  }, [])
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="outline">
            Terminal tab actions
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <TerminalTabSplitMenuSection
            unifiedTabId={splitTabId}
            groupId="storybook-terminal-group"
            tabId={splitTabId}
            isActive
            onActivate={() => {}}
            splitRightShortcut=""
            splitDownShortcut=""
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <div
        className={
          direction === 'vertical' ? 'mt-2 grid grid-cols-2 gap-1' : 'mt-2 grid grid-cols-1 gap-1'
        }
        data-split-direction={direction}
      >
        <TerminalPreview theme={theme} title="Terminal 1" />
        <TerminalPreview theme={theme} title="Terminal 2" />
      </div>
    </>
  )
}

function SearchableTerminal({ theme }: { theme: Theme }) {
  const terminalContainer = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const searchState = useRef({ query: '', caseSensitive: false, regex: false })
  const [searchAddon, setSearchAddon] = useState<SearchAddon | null>(null)
  const [open, setOpen] = useState(true)
  useEffect(() => {
    const container = terminalContainer.current
    if (!container) {
      return
    }
    const terminal = new Terminal({
      cols: 52,
      rows: 15,
      disableStdin: true,
      allowProposedApi: true,
      theme:
        theme === 'dark'
          ? { background: '#111318', foreground: '#ced2dd' }
          : { background: '#f5f6f8', foreground: '#20242b' }
    })
    const addon = new SearchAddon()
    terminal.open(container)
    terminal.loadAddon(addon)
    terminalRef.current = terminal
    let mounted = true
    terminal.write(terminalOutput, () => {
      if (mounted) {
        setSearchAddon(addon)
      }
    })
    return () => {
      mounted = false
      terminalRef.current = null
      // Let the search child remove its decorations and subscription before disposing xterm.
      queueMicrotask(() => terminal.dispose())
    }
  }, [theme])
  return (
    <div
      className="relative overflow-hidden rounded-md border border-border bg-card p-3"
      onKeyDownCapture={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
          event.preventDefault()
          setOpen(true)
        }
      }}
    >
      <div ref={terminalContainer} />
      {searchAddon && (
        <TerminalSearch
          isOpen={open}
          onClose={() => {
            setOpen(false)
            terminalRef.current?.focus()
          }}
          searchAddon={searchAddon}
          searchStateRef={searchState}
        />
      )}
    </div>
  )
}

type TerminalState =
  | 'ready'
  | 'split-right'
  | 'split-down'
  | 'search'
  | 'restoring'
  | 'restored'
  | 'resume-unavailable'
  | 'sleeping'
  | 'paused'
  | 'live_cap'
  | 'pressure'
  | 'deadline'
  | 'exited'
  | 'closed'
  | 'mobile'
  | 'phone-fit'
  | 'recovering'
  | 'disconnected'
  | 'sign-in'
  | 'pairing-refused'
  | 'server-replaced'
  | 'ssh-connecting'
  | 'ssh-rejected'
  | 'ssh-removed'

type TerminalStoryArgs = {
  state: TerminalState
  onOpenServerSettings: () => void
}

function TerminalExample({
  theme,
  state,
  onOpenServerSettings
}: TerminalStoryArgs & { theme: Theme }) {
  const [current, setCurrent] = useState<TerminalState>(state)
  useEffect(() => {
    if (state !== 'ssh-rejected') {
      return
    }
    return installTerminalApi('ssh', {
      async connect({ targetId }) {
        if (targetId === terminalHost.id) {
          setCurrent('ssh-connecting')
        }
        return null
      }
    })
  }, [state])
  const resume = () => setCurrent('ready')
  if (current === 'closed') {
    return null
  }
  if (current === 'split-right' || current === 'split-down') {
    return (
      <TerminalSplit
        theme={theme}
        initialDirection={current === 'split-right' ? 'vertical' : 'horizontal'}
      />
    )
  }
  if (current === 'search') {
    return <SearchableTerminal key={theme} theme={theme} />
  }
  if (current === 'restoring') {
    return (
      <div className="relative h-[352px] rounded-md border border-border">
        <TerminalRestoringPlaceholder />
      </div>
    )
  }
  return (
    <div className="relative">
      <TerminalPreview theme={theme} />
      {(current === 'restored' || current === 'resume-unavailable') && (
        <SessionRestoredBanner visible reason={current} />
      )}
      {(current === 'sleeping' ||
        current === 'paused' ||
        current === 'live_cap' ||
        current === 'pressure' ||
        current === 'deadline') && (
        <TerminalSleepingPaneOverlay
          reason={current}
          onResume={resume}
          onResumeAutomaticRestores={
            current === 'paused' ? () => setCurrent('sleeping') : undefined
          }
        />
      )}
      {current === 'exited' && (
        <TerminalProcessExitOverlay
          processExit={{ paneId: 1, exitCode: 127 }}
          onRestart={resume}
          onClose={() => setCurrent('closed')}
        />
      )}
      {(current === 'mobile' || current === 'phone-fit') && (
        <MobileDriverOverlay
          driver={
            current === 'mobile'
              ? { kind: 'mobile', clientId: 'storybook-phone' }
              : { kind: 'idle' }
          }
          hasFitOverride
          onAction={resume}
        />
      )}
      {(current === 'recovering' ||
        current === 'disconnected' ||
        current === 'sign-in' ||
        current === 'pairing-refused' ||
        current === 'server-replaced') && (
        <TerminalRemoteRuntimeReconnectBanner
          phase={current === 'recovering' ? 'recovering' : 'disconnected'}
          onReconnect={() => setCurrent('recovering')}
          pairingRefused={current === 'pairing-refused' || current === 'server-replaced'}
          awaitingSignIn={current === 'sign-in'}
          onOpenReplacedServerSettings={current === 'server-replaced' ? onOpenServerSettings : null}
        />
      )}
      {(current === 'ssh-connecting' ||
        current === 'ssh-rejected' ||
        current === 'ssh-removed') && (
        <TerminalSshReconnectOverlay
          targetId={terminalHost.id}
          targetLabel={terminalHost.label}
          status={
            current === 'ssh-connecting'
              ? 'reconnecting'
              : current === 'ssh-rejected'
                ? 'auth-failed'
                : 'disconnected'
          }
          error={current === 'ssh-rejected' ? 'Permission denied (publickey).' : undefined}
          targetRemoved={current === 'ssh-removed'}
        />
      )}
    </div>
  )
}

const meta = {
  title: 'Tools/Terminal',
  tags: ['autodocs'],
  args: { state: 'ready', onOpenServerSettings: fn() },
  render: (args, { globals }) => (
    <main className="mx-auto max-w-5xl p-4">
      <TerminalExample key={args.state} {...args} theme={storyEnvironment(globals).theme} />
    </main>
  )
} satisfies Meta<TerminalStoryArgs>

export default meta
type Story = StoryObj<typeof meta>

export const Regular: Story = {
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText(/preview\.test\.ts/)).toBeVisible()
    const divider = canvas.getByRole('switch', { name: 'Show pane divider in preview' })
    await userEvent.click(divider)
    await expect(divider).toBeChecked()
    await userEvent.keyboard(' ')
    await expect(divider).not.toBeChecked()
  }
}

export const SplitRight: Story = {
  // The interaction ends in Split Down. The visual comparison should show Split Right.
  tags: ['snapshot-initial'],
  args: { state: 'split-right' },
  async play({ canvas, canvasElement, userEvent }) {
    await expect(canvas.getByText('Terminal 1')).toBeVisible()
    await expect(canvas.getByText('Terminal 2')).toBeVisible()
    const panes = canvasElement.querySelector('[data-split-direction]')
    await expect(panes).toHaveAttribute('data-split-direction', 'vertical')
    await userEvent.click(canvas.getByRole('button', { name: 'Terminal tab actions' }))
    const portal = within(canvasElement.ownerDocument.body)
    await userEvent.hover(await portal.findByRole('menuitem', { name: 'Split terminal' }))
    await userEvent.click(await portal.findByRole('menuitem', { name: 'Split terminal down' }))
    await waitFor(() => expect(panes).toHaveAttribute('data-split-direction', 'horizontal'))
  }
}

export const SplitDown: Story = {
  args: { state: 'split-down' },
  async play({ canvas, canvasElement }) {
    await expect(canvas.getByText('Terminal 2')).toBeVisible()
    await expect(canvasElement.querySelector('[data-split-direction]')).toHaveAttribute(
      'data-split-direction',
      'horizontal'
    )
  }
}

export const Search: Story = {
  args: { state: 'search' },
  async play({ canvas, userEvent }) {
    const input = await canvas.findByPlaceholderText('Search...')
    await expect(input).toHaveFocus()
    await userEvent.type(input, 'const size')
    await expect(await canvas.findByText(/^[12]\/2$/)).toBeVisible()
    await userEvent.keyboard('{Enter}')
    await userEvent.clear(input)
    await userEvent.type(input, 'not-in-recording')
    await expect(canvas.getByText('No results')).toBeVisible()
    await userEvent.keyboard('{Escape}')
    await expect(input).not.toBeInTheDocument()
  }
}

export const Restoring: Story = {
  args: { state: 'restoring' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Restoring terminal')
  }
}

export const SessionRestored: Story = {
  args: { state: 'restored' },
  async play({ canvas }) {
    await expect(canvas.getByText(SESSION_RESTORED_BANNER_TEXT)).toBeVisible()
  }
}

export const SessionResumeUnavailable: Story = {
  args: { state: 'resume-unavailable' },
  async play({ canvas }) {
    await expect(canvas.getByText(SESSION_RESUME_UNAVAILABLE_BANNER_TEXT)).toBeVisible()
  }
}

export const Sleeping: Story = {
  args: { state: 'sleeping' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('This workspace was put to sleep')
    await userEvent.click(canvas.getByRole('button', { name: 'Resume' }))
    await expect(canvas.queryByRole('status')).not.toBeInTheDocument()
  }
}

export const AutomaticRestoresPaused: Story = {
  args: { state: 'paused' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Automatic restores are paused')
    await userEvent.click(canvas.getByRole('button', { name: 'Resume automatic restores' }))
    await expect(canvas.getByRole('status')).toHaveTextContent('This workspace was put to sleep')
  }
}

export const TerminalLimitReached: Story = {
  args: { state: 'live_cap' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'reached a running terminal or restore limit'
    )
  }
}

export const HostUnderPressure: Story = {
  args: { state: 'pressure' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('The host is under heavy load')
  }
}

export const RestoreDeadlineReached: Story = {
  args: { state: 'deadline' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'The host was busy restoring other terminals'
    )
  }
}

export const ProcessExited: Story = {
  args: { state: 'exited' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('alert')).toHaveTextContent('exit code 127')
    await userEvent.click(canvas.getByRole('button', { name: 'Restart' }))
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const MobileDriving: Story = {
  args: { state: 'mobile' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Your phone is in control')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Minimize' }))
    await userEvent.click(canvas.getByRole('button', { name: 'Phone driving' }))
    await expect(canvas.getByText('Your phone is in control')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Take back' }))
    await expect(canvas.queryByText('Your phone is in control')).not.toBeInTheDocument()
  }
}

export const HeldAtPhoneSize: Story = {
  args: { state: 'phone-fit' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('Still sized for your phone')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Restore' }))
    await expect(canvas.queryByText('Still sized for your phone')).not.toBeInTheDocument()
  }
}

export const Recovering: Story = {
  args: { state: 'recovering' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Reconnecting to remote runtime')
  }
}

export const Disconnected: Story = {
  args: { state: 'disconnected' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Remote runtime disconnected')
    await userEvent.click(canvas.getByRole('button', { name: 'Reconnect' }))
    await expect(canvas.getByRole('status')).toHaveTextContent('Reconnecting to remote runtime')
  }
}

export const AwaitingSshSignIn: Story = {
  args: { state: 'sign-in' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Waiting for SSH sign-in')
    await expect(canvas.getByRole('button', { name: 'Sign in' })).toBeVisible()
  }
}

export const PairingRefused: Story = {
  args: { state: 'pairing-refused' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'This host no longer accepts this computer'
    )
  }
}

export const ServerReplaced: Story = {
  args: { state: 'server-replaced', onOpenServerSettings: fn() },
  async play({ args, canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'This host runs a different Quirky server'
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Open server settings' }))
    await expect(args.onOpenServerSettings).toHaveBeenCalledTimes(1)
  }
}

export const SshConnecting: Story = {
  args: { state: 'ssh-connecting' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('Connecting to Build host')
    await expect(canvas.getByRole('button', { name: /connecting/i })).toBeDisabled()
  }
}

export const SshAuthenticationRejected: Story = {
  args: { state: 'ssh-rejected' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('status')).toHaveTextContent(
      'Authentication failed for Build host'
    )
    await expect(canvas.getByText('Permission denied (publickey).')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Reconnect' }))
    await expect(canvas.getByRole('status')).toHaveTextContent('Connecting to Build host')
  }
}

export const SshHostRemoved: Story = {
  args: { state: 'ssh-removed' },
  async play({ canvas }) {
    await expect(canvas.getByRole('status')).toHaveTextContent('SSH host removed')
    await expect(canvas.queryByRole('button', { name: /^Connect/ })).not.toBeInTheDocument()
  }
}
