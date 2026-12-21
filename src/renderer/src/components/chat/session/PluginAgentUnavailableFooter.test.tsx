// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginAgentStatus } from '@/lib/plugin-agent-status'
import type { ComposerHarnessSwitch } from '../composer/composer-types'
import type { ComposerHarnessController } from '../composer/use-composer-harness-switch'

type MockState = {
  harness: ComposerHarnessSwitch | undefined
  draft: boolean
  switchDraft: ReturnType<typeof vi.fn>
  switchTo: ReturnType<typeof vi.fn<ComposerHarnessSwitch['switchTo']>>
  checkAgain: ReturnType<typeof vi.fn>
  openPlugins: ReturnType<typeof vi.fn>
  writeClipboardText: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted((): MockState => ({
  harness: undefined,
  draft: false,
  switchDraft: vi.fn(),
  switchTo: vi.fn<ComposerHarnessSwitch['switchTo']>(),
  checkAgain: vi.fn(),
  openPlugins: vi.fn(),
  writeClipboardText: vi.fn(async () => undefined)
}))

vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values?.[name]))
}))
vi.mock('@/lib/structured-agent-session-launch-label', () => ({
  structuredAgentLabel: (agent: string) => (agent.startsWith('pi-bolt') ? 'Pi-Bolt' : 'Claude')
}))
vi.mock('@/lib/runnable-chat-engines', () => ({ listRunnableChatEngines: () => ['claude'] }))
vi.mock('@/lib/structured-agent-session-draft-launch', () => ({
  switchStructuredDraftEngine: mocks.switchDraft
}))
vi.mock('@/lib/structured-agent-session-launch-registry', () => ({
  useStructuredAgentSessionLaunchDraft: () => mocks.draft
}))
vi.mock('@/store', () => ({ useAppStore: (select: (state: unknown) => unknown) => select({}) }))
vi.mock('../composer/use-composer-harness-switch', () => ({
  useComposerHarnessSwitch: () => ({ harness: mocks.harness, confirm: null, failure: null })
}))
vi.mock('../composer/use-host-harness-catalog', () => ({
  useHostHarnessCatalog: () => ({
    hostLabel: 'This Mac',
    pluginAgent: () => ({ checkAgain: mocks.checkAgain, openPlugins: mocks.openPlugins })
  })
}))

import { PluginAgentUnavailableFooter } from './PluginAgentUnavailableFooter'

const AGENT = 'pi-bolt-p0123456789'

const controller: ComposerHarnessController = {
  isWorking: false,
  // SAFETY: the switch hook is mocked, so the footer never reads the controller.
  backgroundTasks: { show: false } as ComposerHarnessController['backgroundTasks'],
  prompts: [],
  journalItems: [],
  // SAFETY: as above.
  optionSurface: {} as ComposerHarnessController['optionSurface']
}

function renderFooter(status: PluginAgentStatus): void {
  render(
    <PluginAgentUnavailableFooter
      status={status}
      controller={controller}
      sessionId="session-1"
      agent={AGENT}
      target={{ kind: 'local' }}
      isVisible
      worktreeId="wt-1"
      notices={[]}
    />
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.draft = false
  mocks.harness = {
    heading: 'Engine',
    harnesses: [
      {
        agent: 'claude',
        label: 'Claude',
        isCurrent: false,
        unavailableReason: null,
        startsOn: null,
        usedHere: false
      }
    ],
    choicesFor: () => ({
      state: 'ready',
      choices: [{ id: 'default', label: 'Default model', lastUsed: false }]
    }),
    footerFor: () => 'Switches now.',
    prepare: () => {},
    switchTo: mocks.switchTo
  }
  Object.assign(window, { api: { ui: { writeClipboardText: mocks.writeClipboardText } } })
})
afterEach(cleanup)

describe('the footer of a chat whose plugin agent cannot run', () => {
  it.each<[PluginAgentStatus, string]>([
    [{ kind: 'plugin-off' }, 'The Pi-Bolt plugin is off.'],
    [{ kind: 'approval-needed' }, 'Pi-Bolt needs your approval before it can run.'],
    [{ kind: 'program-missing' }, 'Pi-Bolt isn’t installed on This Mac.'],
    [{ kind: 'version-unsupported' }, 'This version of Pi-Bolt isn’t supported.']
  ])('says why for %o and that the chat stays readable', (status, reason) => {
    renderFooter(status)

    expect(screen.getAllByText(reason).length).toBeGreaterThan(0)
    expect(screen.getByRole('status')).toHaveTextContent('You can still read this chat.')
  })

  it("copies the plugin's install command and checks again, running nothing", async () => {
    renderFooter({ kind: 'program-missing', install: 'brew install pi-bolt' })

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }))

    expect(mocks.writeClipboardText).toHaveBeenCalledWith('brew install pi-bolt')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeVisible())
    expect(mocks.checkAgain).toHaveBeenCalledOnce()
  })

  it('switches a created chat to another agent', () => {
    renderFooter({ kind: 'plugin-off' })

    fireEvent.click(screen.getByRole('button', { name: 'Continue with another agent' }))
    fireEvent.click(screen.getByRole('radio', { name: /Claude/ }))
    fireEvent.click(screen.getByRole('button', { name: /Default model/ }))

    expect(mocks.switchTo).toHaveBeenCalledWith('claude', undefined)
  })

  it('moves an unsent chat to another agent without a host session', () => {
    mocks.draft = true
    renderFooter({ kind: 'plugin-off' })

    fireEvent.click(screen.getByRole('button', { name: 'Continue with another agent' }))
    fireEvent.click(screen.getByRole('radio', { name: /Claude/ }))

    expect(mocks.switchDraft).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      sessionId: 'session-1',
      engine: 'claude'
    })
  })
})
