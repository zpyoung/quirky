// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionAgentAvailability } from '../../../../shared/agent-session-agent-availability'
import { decodeAgentSessionAgentsResult } from '../../../../shared/agent-session-registered-agents'
import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session-wire'
import { getDefaultSettings } from '../../../../shared/constants'
import type { TuiAgent } from '../../../../shared/tui-agent'

import { PI_BOLT_AGENT_ID as PI } from '../../../../shared/plugins/pi-bolt-agent-id'

const host = vi.hoisted(() => ({
  verdicts: new Map<string, AgentSessionAgentAvailability>(),
  catalog: null as AgentSessionModelCatalogResult | null,
  asked: new Array<string>(),
  failing: false,
  gate: Promise.resolve()
}))

vi.mock('@/runtime/host-structured-agents', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readHostStructuredAgentsForRuntime: () => registeredAgents()
}))
vi.mock('@/runtime/use-host-structured-agent-availability', () => ({
  useHostStructuredAgentAvailability: () => ({ state: 'received', byAgent: host.verdicts })
}))
vi.mock('@/runtime/structured-agent-session-host-capability', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useStructuredAgentSessionHostCapability: () => true,
  useStructuredAgentSessionHostCapabilityState: () => 'supported'
}))
vi.mock('@/runtime/structured-agent-session-client', () => ({
  callStructuredAgentSession: async (
    _target: unknown,
    _method: string,
    params: { agent: string }
  ) => {
    host.asked.push(params.agent)
    await host.gate
    if (host.failing) {
      throw new Error('listing failed')
    }
    return (params.agent === PI && host.catalog) || { origin: 'unknown' }
  }
}))
vi.mock('@/runtime/agent-cli-update-state', () => ({ useAgentCliUpdateGroup: () => undefined }))
vi.mock('@/components/status-bar/AgentCliUpdateStatusSegment', () => ({
  AgentCliUpdateRow: () => null
}))

import type { AutomationDraft } from '@/components/automations/AutomationEditorDialog'
import { AutomationAgentLaunchFields } from '@/components/automations/fork-automation-launch-settings/AutomationAgentLaunchFields'
import { TooltipProvider } from '@/components/ui/tooltip'
import { getAgentCatalog } from '@/lib/agent-catalog'
import { NewWorkspaceComposerAgentSection } from '@/components/new-workspace/NewWorkspaceComposerAgentSection'
import { recordHostPluginAgents } from '@/lib/plugin-agent-directory'
import { forgetHostModelCatalogSnapshots } from '@/runtime/host-model-catalog-snapshots'
import { useAppStore } from '@/store'
import AgentLaunchPicker, { type AgentLaunchPick } from './AgentLaunchPicker'

function registeredAgents() {
  const decoded = decodeAgentSessionAgentsResult({
    agents: [
      { agent: 'claude', capabilities: {} },
      { agent: PI, capabilities: {}, displayName: 'Pi-Bolt', driver: 'pi-rpc' }
    ]
  })
  return decoded ?? []
}

const originalState = useAppStore.getState()

function seed(installed: TuiAgent[], switchedOff: Record<string, boolean> = {}, saved?: string) {
  useAppStore.setState({
    detectedAgentIds: installed,
    settings: {
      ...getDefaultSettings('/home/test'),
      disabledTuiAgents: [],
      nativeChatProviders: switchedOff,
      ...(saved ? { newChatEngine: { agent: saved } } : {})
    }
  })
}

const AUTOMATION_DRAFT: AutomationDraft = {
  name: '',
  prompt: '',
  agentId: 'claude',
  launchSurface: 'chat',
  extraAgentArgs: '',
  launchOverrides: {},
  projectId: '',
  workspaceMode: 'existing',
  workspaceId: '',
  baseBranch: '',
  reuseSession: false,
  precheckCommand: '',
  precheckTimeoutSeconds: '30',
  preset: 'weekly',
  time: '09:15',
  dayOfWeek: '5',
  customSchedule: '',
  missedRunGraceMinutes: '720',
  savedSchedule: null,
  scheduleWarning: null
}

function renderPicker(onValueChange = vi.fn()) {
  render(
    <TooltipProvider>
      <AgentLaunchPicker
        embedded
        target={{ kind: 'local' }}
        value={{ agent: null }}
        onValueChange={onValueChange}
        allowChat
        allowBlankTerminal
      />
    </TooltipProvider>
  )
  return onValueChange
}

const chatTile = () => screen.getByRole('button', { name: 'Chat' })
const piBoltTile = () => screen.getByRole('button', { name: 'Pi-Bolt' })
const engines = () => within(screen.getByLabelText('Chat engine')).getAllByRole('radio')
const engineNames = () => engines().map((engine) => engine.textContent)

beforeEach(() => {
  host.verdicts = new Map([
    ['claude', { agent: 'claude', state: 'available' }],
    [PI, { agent: PI, state: 'available' }]
  ])
  host.catalog = null
  host.asked = []
  host.failing = false
  host.gate = Promise.resolve()
  forgetHostModelCatalogSnapshots({ kind: 'local' })
  recordHostPluginAgents('local', registeredAgents())
  seed([])
})

afterEach(() => {
  cleanup()
  useAppStore.setState(originalState, true)
})

const listing = (...labels: string[]): AgentSessionModelCatalogResult => ({
  origin: 'probe',
  fetchedAt: 1,
  models: labels.map((label) => ({
    id: label.toLowerCase().replace(' ', '-'),
    label,
    isDefault: false,
    efforts: []
  }))
})
const searchBox = () => screen.getByRole('textbox', { name: 'Search models and agents' })
const searchFor = (text: string) => fireEvent.change(searchBox(), { target: { value: text } })
const done = () => fireEvent.click(screen.getByRole('button', { name: 'Done' }))
const awaitApproval = () =>
  host.verdicts.set(PI, { agent: PI, state: 'refused', detail: { kind: 'approval-needed' } })
const approve = () =>
  act(async () => {
    host.verdicts.set(PI, { agent: PI, state: 'available' })
    useAppStore.setState(({ settings }) => ({ settings: settings && { ...settings } }))
  })

function renderWorkspaceAgentSection(selectedEphemeralVmRecipeId: string | null): void {
  render(
    <TooltipProvider>
      <NewWorkspaceComposerAgentSection
        quickAgent="claude"
        onQuickAgentChange={vi.fn()}
        onLaunchPickChange={vi.fn()}
        onOpenAgentSettings={vi.fn()}
        createDisabled={false}
        onCreate={vi.fn()}
        advancedOpen={false}
        onToggleAdvanced={vi.fn()}
        selectedRepoConnectionId={null}
        selectedEphemeralVmRecipeId={selectedEphemeralVmRecipeId}
      />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: /^Claude/ }))
  fireEvent.click(chatTile())
}

describe('a plugin agent in the launch picker', () => {
  it('opens directly when Pi-Bolt is the only agent', async () => {
    seed([])
    host.catalog = {
      origin: 'probe',
      fetchedAt: 1,
      models: [{ id: 'stub-large', label: 'Stub Large', isDefault: true, efforts: [] }]
    }
    const onValueChange = renderPicker()

    fireEvent.click(piBoltTile())
    expect(piBoltTile()).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByLabelText('Chat engine')).not.toBeInTheDocument()
    expect(await screen.findByRole('radio', { name: /Stub Large/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Permission mode: Full access' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onValueChange).toHaveBeenCalledWith({ agent: 'chat', engine: PI })
  })

  it('has its own tile and is not duplicated inside Chat', () => {
    seed(['claude'])
    renderPicker()

    fireEvent.click(chatTile())

    expect(engineNames()).toEqual(['Claude'])
    expect(piBoltTile()).toHaveAttribute('aria-pressed', 'false')
  })

  it('selects the approved chat launch without first choosing Chat', () => {
    seed(['claude'])
    const onValueChange = renderPicker()

    fireEvent.click(piBoltTile())
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))

    expect(onValueChange).toHaveBeenCalledWith({ agent: 'chat', engine: PI })
  })

  it('keeps Chat distinct when Pi-Bolt is the saved engine', () => {
    seed(['claude'], {}, PI)
    renderPicker()

    fireEvent.click(chatTile())

    expect(engineNames()).toEqual(['Claude'])
    expect(piBoltTile()).toHaveAttribute('aria-pressed', 'false')
  })

  it('is searched by model, and picking a match starts a chat on that model', async () => {
    seed([])
    host.catalog = listing('Zeta Seven')
    const onValueChange = renderPicker()

    searchFor('zeta')
    const group = await screen.findByRole('radiogroup', { name: 'Pi-Bolt' })
    expect(piBoltTile()).not.toHaveClass('opacity-60')
    fireEvent.click(within(group).getByRole('radio', { name: /Zeta Seven/ }))
    done()

    expect(onValueChange).toHaveBeenCalledWith({
      agent: 'chat',
      engine: PI,
      overrides: expect.objectContaining({ model: 'zeta-seven' })
    })
  })

  it('is searched when it is approved after the search has started', async () => {
    seed(['claude'])
    awaitApproval()
    host.catalog = listing('Zeta Seven')
    renderPicker()

    searchFor('z')
    await approve()

    expect(await screen.findByRole('radio', { name: /Zeta Seven/ })).toBeInTheDocument()
  })

  it('is asked once by search even when its listing fails', async () => {
    seed([])
    host.failing = true
    renderPicker()

    for (const text of ['z', 'ze', '', 'zeta']) {
      await act(async () => {
        searchFor(text)
      })
    }

    expect(host.asked).toEqual([PI])
  })

  it('waits for one of two running listings before search asks it', async () => {
    seed(['claude', 'codex'])
    awaitApproval()
    let release = (): void => {}
    host.gate = new Promise((resolve) => {
      release = resolve
    })
    renderPicker()

    searchFor('z')
    await approve()
    expect(host.asked).toEqual(['claude', 'codex'])

    release()
    await waitFor(() => expect(host.asked).toEqual(['claude', 'codex', PI]))
  })

  it('takes Enter on a search match as a chat', async () => {
    seed([])
    host.catalog = listing('Zeta Seven')
    const onValueChange = renderPicker()

    searchFor('zeta')
    await screen.findByRole('radio', { name: /Zeta Seven/ })
    fireEvent.keyDown(searchBox(), { key: 'Enter' })
    done()

    expect(onValueChange).toHaveBeenCalledWith({
      agent: 'chat',
      engine: PI,
      overrides: expect.objectContaining({ model: 'zeta-seven' })
    })
  })

  it('is found by its name and chosen as a chat', () => {
    seed(['claude'])
    const onValueChange = renderPicker()

    searchFor('pi-bolt')
    fireEvent.click(screen.getByRole('button', { name: 'Choose Pi-Bolt' }))
    done()

    expect(onValueChange).toHaveBeenCalledWith({ agent: 'chat', engine: PI })
  })

  it('has its search group after the built-in ones', async () => {
    seed(['claude'])
    host.catalog = listing('Stub Opus')
    renderPicker()

    searchFor('opus')
    await screen.findByRole('radio', { name: /Stub Opus/ })
    const groups = screen
      .getAllByRole('radiogroup')
      .map((group) => group.getAttribute('aria-label'))

    expect(groups[0]).toBe('Claude')
    expect(groups.at(-1)).toBe('Pi-Bolt')
  })

  it('is not offered for a new workspace that runs on a VM recipe', () => {
    seed(['claude'])
    renderWorkspaceAgentSection('recipe-1')
    expect(screen.queryByRole('button', { name: 'Pi-Bolt' })).not.toBeInTheDocument()
    expect(engineNames()).toEqual(['Claude'])
  })

  it('is offered for a new workspace on this computer', () => {
    seed(['claude'])
    renderWorkspaceAgentSection(null)
    expect(piBoltTile()).toBeEnabled()
    expect(engineNames()).toEqual(['Claude'])
  })

  it('says to sign in with the agent itself, not in Accounts settings', async () => {
    seed([])
    host.catalog = { origin: 'unknown', unavailable: { reason: 'notSignedIn' } }
    renderPicker()

    fireEvent.click(piBoltTile())

    expect(await screen.findByText(/Pi-Bolt has no signed-in provider/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Accounts settings' })).not.toBeInTheDocument()
  })

  it.each([
    ['is waiting for approval', { kind: 'approval-needed' as const }],
    ['is missing its program', { kind: 'program-missing' as const }]
  ])('is not offered while it %s', (_state, detail) => {
    seed(['claude'])
    host.verdicts.set(PI, { agent: PI, state: 'refused', detail })
    renderPicker()

    fireEvent.click(chatTile())
    expect(screen.queryByRole('button', { name: 'Pi-Bolt' })).not.toBeInTheDocument()
    expect(engineNames()).toEqual(['Claude'])
  })

  it('is not offered when it is switched off in Chat engines', () => {
    seed(['claude'], { [PI]: false })
    renderPicker()

    fireEvent.click(chatTile())
    expect(screen.queryByRole('button', { name: 'Pi-Bolt' })).not.toBeInTheDocument()
    expect(engineNames()).toEqual(['Claude'])
  })

  it('offers Pi-Bolt directly to a chat-capable automation', () => {
    seed(['claude'])
    render(
      <TooltipProvider>
        <AutomationAgentLaunchFields
          draft={AUTOMATION_DRAFT}
          settings={useAppStore.getState().settings}
          visibleAgents={getAgentCatalog()}
          pickerTriggerClassName=""
          launchOverridesGate="supported"
          target={{ kind: 'local' }}
          allowChat
          onDraftChange={vi.fn()}
        />
      </TooltipProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Agent' }))

    expect(engineNames()).toEqual(['Claude'])
    fireEvent.click(piBoltTile())
    expect(piBoltTile()).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByLabelText('Chat engine')).not.toBeInTheDocument()
  })
})

describe('the agent field of a new worktree', () => {
  function renderField(launchPick: AgentLaunchPick) {
    seed(['claude'])
    render(
      <TooltipProvider>
        <NewWorkspaceComposerAgentSection
          quickAgent="claude"
          launchPick={launchPick}
          onQuickAgentChange={vi.fn()}
          onLaunchPickChange={vi.fn()}
          onOpenAgentSettings={vi.fn()}
          createDisabled={false}
          onCreate={vi.fn()}
          advancedOpen={false}
          onToggleAdvanced={vi.fn()}
          selectedRepoConnectionId={null}
          selectedEphemeralVmRecipeId={null}
        />
      </TooltipProvider>
    )
    return screen.getByRole('button', { name: /^Claude/ })
  }

  // the person read only "Claude · Agent decides" on the field; the mode was in a hover label
  it('says Full access on its face when Claude would start with bypass permissions on', () => {
    const field = renderField({ agent: 'claude' })

    expect(field).toHaveTextContent(/Claude/)
    expect(field).toHaveTextContent(/Agent decides/)
    expect(field).toHaveTextContent(/Full access/)
  })

  it('says Accept edits on its face once that mode is picked', () => {
    const field = renderField({
      agent: 'claude',
      overrides: { optionValues: { permissionMode: 'accept-edits' } }
    })

    expect(field).toHaveTextContent(/Accept edits/)
    expect(field).not.toHaveTextContent(/Full access/)
  })
})
