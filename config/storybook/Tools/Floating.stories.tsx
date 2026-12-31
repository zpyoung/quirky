import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useState } from 'react'
import { expect, waitFor } from 'storybook/test'
import { FloatingTerminalEmptyState } from '@/components/floating-terminal/FloatingTerminalEmptyState'
import { FloatingTerminalResizeHandles } from '@/components/floating-terminal/FloatingTerminalResizeHandles'
import {
  clampFloatingTerminalBounds,
  getDefaultFloatingTerminalBounds
} from '@/components/floating-terminal/floating-terminal-panel-bounds'
import { PlainSshTerminalPanels } from '@/components/plain-ssh-terminal/PlainSshTerminalPanels'
import { TerminalSettingsPreview } from '@/components/settings/TerminalSettingsPreview'
import { removePlainSshPanel, showPlainSshPanel } from '@/ssh/plain-ssh-terminal-panels'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  installPlainSshPreview,
  terminalHost,
  terminalSettings,
  type PlainSshScenario
} from './terminal-data'

const unbound = { keys: [], doubleTap: false }
const sshTitle = 'Plain SSH · Build host'
type FloatingState = 'empty' | 'terminal' | 'browser-unavailable' | PlainSshScenario

function FloatingWorkspace({
  initialState,
  theme
}: {
  initialState: 'empty' | 'terminal' | 'browser-unavailable'
  theme: StoryEnvironment['theme']
}) {
  const [state, setState] = useState<'empty' | 'terminal' | 'minimized'>(
    initialState === 'terminal' ? 'terminal' : 'empty'
  )
  const [bounds, setBounds] = useState(getDefaultFloatingTerminalBounds)
  const [previewBounds, setPreviewBounds] = useState<typeof bounds | null>(null)
  if (state === 'minimized') {
    return null
  }
  return (
    <section
      aria-label="Floating workspace"
      className="fixed flex max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-floating"
      style={previewBounds ?? bounds}
    >
      {state === 'empty' ? (
        <FloatingTerminalEmptyState
          onNewTerminal={() => setState('terminal')}
          onNewMarkdown={() => {}}
          onOpenMarkdown={() => {}}
          onNewBrowser={() => {}}
          showNewBrowser={initialState !== 'browser-unavailable'}
          onClose={() => setState('minimized')}
          onFocusPanel={() => {}}
          newTerminalShortcut={unbound}
          newBrowserShortcut={unbound}
          newMarkdownShortcut={unbound}
          openMarkdownShortcut={unbound}
          closeShortcut={unbound}
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto p-3">
          <TerminalSettingsPreview
            title="Floating terminal"
            settings={terminalSettings}
            systemPrefersDark={theme === 'dark'}
            modeOverride={theme}
          />
        </div>
      )}
      <FloatingTerminalResizeHandles
        bounds={bounds}
        onPreviewBounds={(next) => setPreviewBounds(clampFloatingTerminalBounds(next))}
        onCommitBounds={() => {
          if (previewBounds) {
            setBounds(previewBounds)
            setPreviewBounds(null)
          }
        }}
      />
    </section>
  )
}

function PlainSshExample({ scenario }: { scenario: PlainSshScenario }) {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const cleanup = installPlainSshPreview(scenario)
    showPlainSshPanel(terminalHost.id, terminalHost.label)
    setReady(true)
    return () => {
      removePlainSshPanel(terminalHost.id)
      cleanup()
    }
  }, [scenario])
  return ready ? <PlainSshTerminalPanels /> : null
}

const meta = {
  title: 'Tools/Floating',
  tags: ['autodocs'],
  parameters: { docs: { story: { inline: false } } },
  args: { state: 'empty' },
  render: ({ state }, { globals }) => (
    <main className="min-h-screen" key={state}>
      {state === 'empty' || state === 'terminal' || state === 'browser-unavailable' ? (
        <FloatingWorkspace initialState={state} theme={storyEnvironment(globals).theme} />
      ) : (
        <PlainSshExample scenario={state} />
      )}
    </main>
  )
} satisfies Meta<{ state: FloatingState }>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = {
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('button', { name: 'New Browser' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'New Terminal' }))
    await expect(await canvas.findByText('Floating terminal')).toBeVisible()
  }
}

export const TerminalPane: Story = {
  args: { state: 'terminal' },
  async play({ canvas }) {
    await expect(canvas.getByRole('region', { name: 'Floating workspace' })).toBeVisible()
    await expect(canvas.getByText('Floating terminal')).toBeVisible()
  }
}

export const BrowserUnavailable: Story = {
  args: { state: 'browser-unavailable' },
  async play({ canvas, userEvent }) {
    await expect(canvas.queryByRole('button', { name: 'New Browser' })).not.toBeInTheDocument()
    await expect(canvas.getByRole('button', { name: 'New Terminal' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Minimize' }))
    await expect(
      canvas.queryByRole('region', { name: 'Floating workspace' })
    ).not.toBeInTheDocument()
  }
}

export const PlainSshOpening: Story = {
  args: { state: 'opening' },
  async play({ canvas }) {
    const window = await canvas.findByRole('region', { name: sshTitle })
    await expect(window).toHaveTextContent('Plain SSH — unmanaged')
    await expect(canvas.queryByText(/working tree clean/)).not.toBeInTheDocument()
  }
}

export const PlainSsh: Story = {
  args: { state: 'open' },
  async play({ canvas, userEvent }) {
    await waitFor(() => expect(canvas.getByText('working tree clean')).toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: 'Minimize' }))
    await expect(canvas.queryByRole('region', { name: sshTitle })).not.toBeInTheDocument()
    await userEvent.click(canvas.getByRole('button', { name: sshTitle }))
    await waitFor(() => expect(canvas.getByText('working tree clean')).toBeVisible())
    await userEvent.click(canvas.getByRole('button', { name: 'Close and end session' }))
    await expect(canvas.queryByRole('region', { name: sshTitle })).not.toBeInTheDocument()
  }
}

export const PlainSshOpenFailed: Story = {
  args: { state: 'failed' },
  async play({ canvas }) {
    await expect(
      await canvas.findByText('ssh: Could not resolve hostname build.example.invalid')
    ).toBeVisible()
  }
}

export const PlainSshEnded: Story = {
  args: { state: 'ended' },
  async play({ canvas }) {
    await expect(await canvas.findByText(/ssh exited with code 255/)).toBeVisible()
    await waitFor(() => expect(canvas.getByText('working tree clean')).toBeVisible())
  }
}
