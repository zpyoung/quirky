// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { ComposerHarnessSwitch, ComposerPluginAgent } from './composer-types'
import { HarnessSection } from './HarnessSection'
import { EngineSection } from './ModelChip'

const AGENT = 'pi-bolt-p0123456789'

const plugin = (overrides: Partial<ComposerPluginAgent>): ComposerPluginAgent => ({
  status: null,
  models: 'listed',
  hostLabel: 'This Mac',
  remote: false,
  checkAgain: vi.fn(),
  openPlugins: vi.fn(),
  ...overrides
})

function harness(facts: ComposerPluginAgent, reason: string | null): ComposerHarnessSwitch {
  return {
    heading: 'Engine',
    harnesses: [
      {
        agent: AGENT,
        label: 'Pi-Bolt',
        isCurrent: false,
        unavailableReason: reason,
        startsOn: null,
        usedHere: false,
        plugin: facts
      }
    ],
    choicesFor: () => ({
      state: 'ready',
      choices: [{ id: 'sonnet', label: 'Claude Sonnet', lastUsed: false }]
    }),
    footerFor: () => 'Switches now.',
    prepare: vi.fn(),
    switchTo: vi.fn()
  }
}

afterEach(cleanup)

const show = (ui: React.ReactNode): void => {
  render(<TooltipProvider>{ui}</TooltipProvider>)
}

const look = (): void => {
  fireEvent.click(screen.getByRole('radio', { name: /Pi-Bolt/ }))
}

describe("a plugin agent's row in the engine picker", () => {
  it('is tagged and lists the models it reports', () => {
    show(<HarnessSection harness={harness(plugin({}), null)} onSwitched={() => {}} />)
    look()

    expect(screen.getByText('plugin')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Claude Sonnet/ })).toBeInTheDocument()
  })

  it.each<[ComposerPluginAgent['models'], string]>([
    ['loading', 'Asking Pi-Bolt for its models…'],
    ['signed-out', 'Pi-Bolt has no signed-in provider.']
  ])('says so while its models are %s', (models, words) => {
    show(<HarnessSection harness={harness(plugin({ models }), null)} onSwitched={() => {}} />)
    look()

    expect(screen.getByText(words, { exact: false })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Claude Sonnet/ })).toBeNull()
  })

  it('shows the install command, and no models, when the program is missing', () => {
    const facts = plugin({ status: { kind: 'program-missing', install: 'brew install pi-bolt' } })
    show(
      <HarnessSection harness={harness(facts, 'not installed on This Mac')} onSwitched={() => {}} />
    )
    look()

    expect(screen.getByText('brew install pi-bolt')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Claude Sonnet/ })).toBeNull()
  })

  it('cannot be picked for a new chat while it cannot run, and says what to do', () => {
    const onPick = vi.fn()
    show(
      <EngineSection
        choice={{
          engines: [
            { id: 'claude', label: 'Claude' },
            {
              id: AGENT,
              label: 'Pi-Bolt',
              plugin: plugin({ status: { kind: 'approval-needed' } })
            }
          ],
          current: 'claude',
          locked: false,
          onPick
        }}
      />
    )
    look()

    expect(onPick).not.toHaveBeenCalled()
    expect(
      screen.getByText('Pi-Bolt needs your approval on This Mac before it can run.')
    ).toBeInTheDocument()
  })
})
