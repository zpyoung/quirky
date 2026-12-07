// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { i18n } from '../../i18n/i18n'

const mocks = vi.hoisted(() => ({
  state: Object.fromEntries<unknown>([]),
  bridge: { create: vi.fn(), get: vi.fn() },
  closeModal: vi.fn(),
  applyWorkstream: vi.fn(),
  openWorkstreamHome: vi.fn(),
  issuesGet: vi.fn(),
  issuesUpdate: vi.fn(),
  issuesStartWork: vi.fn(),
  toastError: vi.fn(),
  jiraIssue: {
    key: 'ACME-398',
    title: 'Webhook retries',
    url: 'https://acme.atlassian.net/browse/ACME-398',
    status: { name: 'In progress' }
  }
}))

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) => selector(mocks.state)
}))

vi.mock('../../fork-workstreams/workstreams-bridge-access', () => ({
  getWorkstreamsBridge: () => mocks.bridge
}))

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }))

vi.mock('@/runtime/runtime-issues-client', () => ({
  issuesGet: mocks.issuesGet,
  issuesUpdate: mocks.issuesUpdate,
  issuesStartWork: mocks.issuesStartWork
}))

vi.mock('./workstream-home-navigation', () => ({
  openWorkstreamHome: mocks.openWorkstreamHome
}))

vi.mock('@/hooks/useDetectedAgents', () => ({
  useDetectedAgents: () => ({ detectedIds: ['claude', 'codex'] })
}))

vi.mock('@/lib/agent-catalog', () => ({
  getAgentCatalog: () => [
    { id: 'claude', label: 'Claude' },
    { id: 'codex', label: 'Codex' }
  ]
}))

vi.mock('@/components/sidebar/workspace-attachment-source-result', () => ({
  getWorkspaceAttachmentSourceContext: () => null
}))

vi.mock('@/components/sidebar/WorkspaceAttachmentSourceStatus', () => ({
  WorkspaceAttachmentSourceStatus: () => null
}))

vi.mock('@/components/new-workspace/use-smart-workspace-name-field-controller', () => ({
  useSmartWorkspaceNameFieldController: (props: unknown) => props
}))

vi.mock('@/components/new-workspace/smart-workspace-name-field-surface', () => ({
  renderSmartWorkspaceNameField: (controller: {
    value: string
    onValueChange: (value: string) => void
    onJiraIssueSelect?: (issue: unknown, sourceContext: unknown) => void
  }) => (
    <>
      <input
        aria-label="name field"
        value={controller.value}
        onChange={(event) => controller.onValueChange(event.target.value)}
      />
      <button type="button" onClick={() => controller.onJiraIssueSelect?.(mocks.jiraIssue, null)}>
        pick jira issue
      </button>
    </>
  )
}))

vi.mock('@/components/agent/AgentCombobox', () => ({
  default: (props: {
    agents: { id: string; label: string }[]
    value: string | null
    onValueChange: (agent: string) => void
  }) => (
    <select
      aria-label="orchestrator agent"
      value={props.value ?? ''}
      onChange={(event) => props.onValueChange(event.target.value)}
    >
      {props.agents.map((agent) => (
        <option key={agent.id} value={agent.id}>
          {agent.label}
        </option>
      ))}
    </select>
  )
}))

import NewWorkstreamDialog from './NewWorkstreamDialog'

const HOME = { hostId: 'local', workspaceKey: 'folder:home-1', folderPath: '/ws/home-1' }
const mountedRoots: Root[] = []

async function renderDialog(): Promise<void> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  mountedRoots.push(root)
  await act(async () => {
    root.render(
      <TooltipProvider>
        <NewWorkstreamDialog />
      </TooltipProvider>
    )
  })
}

function element<T extends Element>(selector: string): T {
  const match = document.body.querySelector<T>(selector)
  if (!match) {
    throw new Error(`Not found: ${selector}`)
  }
  return match
}

function buttonByText(text: string): HTMLButtonElement {
  const match = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) => button.textContent?.trim() === text
  )
  if (!match) {
    throw new Error(`Button not found: ${text}`)
  }
  return match
}

async function typeName(value: string): Promise<void> {
  await act(async () => {
    fireEvent.change(element<HTMLInputElement>('input[aria-label="name field"]'), {
      target: { value }
    })
  })
}

async function pickJiraIssue(): Promise<void> {
  await act(async () => {
    fireEvent.click(buttonByText('pick jira issue'))
  })
}

describe('NewWorkstreamDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en')
    mocks.applyWorkstream.mockResolvedValue(undefined)
    mocks.issuesGet.mockResolvedValue({ issue: { id: 'QRK-12', status: 'todo', revision: 3 } })
    mocks.bridge.create.mockResolvedValue({ workstream: { id: 'ws-new', home: HOME } })
    mocks.state = {
      modalData: {},
      closeModal: mocks.closeModal,
      applyWorkstream: mocks.applyWorkstream,
      repos: [],
      workstreamsById: {},
      settings: { defaultTuiAgent: 'codex', disabledTuiAgents: [] }
    }
  })

  afterEach(async () => {
    await act(async () => {
      for (const root of mountedRoots.splice(0)) {
        root.unmount()
      }
    })
    document.body.innerHTML = ''
  })

  it('keeps Create disabled until there is a name or ticket', async () => {
    await renderDialog()

    expect(buttonByText('Create workstream').disabled).toBe(true)
    await typeName('Checkout tax')
    expect(buttonByText('Create workstream').disabled).toBe(false)
  })

  it('creates with the typed name and the chosen orchestrator agent', async () => {
    await renderDialog()
    expect(element<HTMLSelectElement>('select[aria-label="orchestrator agent"]').value).toBe(
      'codex'
    )

    await typeName('Checkout tax')
    await act(async () => {
      fireEvent.change(element<HTMLSelectElement>('select[aria-label="orchestrator agent"]'), {
        target: { value: 'claude' }
      })
    })
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.bridge.create).toHaveBeenCalledWith({
      name: 'Checkout tax',
      orchestratorAgent: 'claude'
    })
    expect(mocks.closeModal).toHaveBeenCalled()
    expect(mocks.openWorkstreamHome).toHaveBeenCalledWith(expect.objectContaining({ home: HOME }))
  })

  it('creates from a matched tracker item and shows its preview', async () => {
    await renderDialog()

    await pickJiraIssue()
    expect(document.body.textContent).toContain('Webhook retries')
    expect(document.body.textContent).toContain('Jira · In progress')

    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.bridge.create).toHaveBeenCalledWith({
      tracker: {
        provider: 'jira',
        key: 'ACME-398',
        url: 'https://acme.atlassian.net/browse/ACME-398',
        title: 'Webhook retries'
      },
      orchestratorAgent: 'codex'
    })
  })

  function bridgeConflict(workstreamId?: string): Error {
    return Object.assign(new Error('ACME-398 is already linked to a workstream.'), {
      code: 'conflict',
      data: { reason: 'tracker_already_linked', ...(workstreamId ? { workstreamId } : {}) }
    })
  }

  it('shows an inline error and disables Create when the tracker already has a workstream', async () => {
    mocks.bridge.create.mockRejectedValue(bridgeConflict('ws-existing'))
    await renderDialog()
    await pickJiraIssue()

    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    await waitFor(() =>
      expect(element('[role="alert"]').textContent).toContain('ACME-398 already has a workstream.')
    )
    expect(buttonByText('Create workstream').disabled).toBe(true)
    expect(mocks.closeModal).not.toHaveBeenCalled()
  })

  it('opens the workstream named in the error data, by its store name when it is loaded', async () => {
    mocks.bridge.create.mockRejectedValue(bridgeConflict('ws-existing'))
    mocks.state = {
      ...mocks.state,
      workstreamsById: {
        'ws-existing': {
          id: 'ws-existing',
          name: 'Webhook work',
          archivedAt: null,
          tracker: { key: 'OTHER-1' },
          home: HOME
        }
      }
    }
    await renderDialog()
    await pickJiraIssue()
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    await waitFor(() => expect(buttonByText('Open Webhook work')).toBeTruthy())
    await act(async () => {
      fireEvent.click(buttonByText('Open Webhook work'))
    })

    expect(mocks.closeModal).toHaveBeenCalled()
    expect(mocks.openWorkstreamHome).toHaveBeenCalledWith(expect.objectContaining({ home: HOME }))
    expect(mocks.bridge.get).not.toHaveBeenCalled()
  })

  it('fetches the workstream named in the error data when the store does not have it', async () => {
    mocks.bridge.create.mockRejectedValue(bridgeConflict('ws-remote'))
    mocks.bridge.get.mockResolvedValue({ workstream: { id: 'ws-remote', home: HOME } })
    await renderDialog()
    await pickJiraIssue()
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    await waitFor(() => expect(buttonByText('Open ACME-398')).toBeTruthy())
    await act(async () => {
      fireEvent.click(buttonByText('Open ACME-398'))
    })

    expect(mocks.bridge.get).toHaveBeenCalledWith({ id: 'ws-remote' })
    expect(mocks.closeModal).toHaveBeenCalled()
    expect(mocks.openWorkstreamHome).toHaveBeenCalledWith(expect.objectContaining({ home: HOME }))
  })

  it('recognizes the code when the error only carries it in its message', async () => {
    mocks.bridge.create.mockRejectedValue(new Error('workstream tracker_already_linked: ACME-398'))
    await renderDialog()
    await pickJiraIssue()

    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    await waitFor(() =>
      expect(element('[role="alert"]').textContent).toContain('ACME-398 already has a workstream.')
    )
  })

  it('links to the existing workstream when the matched ticket already has one', async () => {
    mocks.state = {
      ...mocks.state,
      workstreamsById: {
        'ws-existing': {
          id: 'ws-existing',
          name: 'ACME-398 webhook retries',
          archivedAt: null,
          tracker: { provider: 'jira', key: 'ACME-398' },
          home: HOME
        }
      }
    }
    await renderDialog()
    await pickJiraIssue()

    expect(buttonByText('Create workstream').disabled).toBe(true)
    await act(async () => {
      fireEvent.click(buttonByText('Open ACME-398 webhook retries'))
    })

    expect(mocks.closeModal).toHaveBeenCalled()
    expect(mocks.openWorkstreamHome).toHaveBeenCalledWith(expect.objectContaining({ home: HOME }))
    expect(mocks.bridge.create).not.toHaveBeenCalled()
  })

  const QUIRKY_ISSUE = { id: 'QRK-12', title: 'Fix reattach', status: 'todo' }

  function createReturnsOrchestrator(
    agentSessionId: string | null,
    state: 'running' | 'starting' | 'stopped' = 'running'
  ): void {
    mocks.bridge.create.mockResolvedValue({
      workstream: {
        id: 'ws-new',
        name: 'QRK-12 Fix reattach',
        home: HOME,
        orchestrator: { agent: 'codex', agentSessionId, state }
      }
    })
  }

  it('creates from a preselected Quirky issue and links the orchestrator as its work', async () => {
    createReturnsOrchestrator('session-1')
    mocks.state = { ...mocks.state, modalData: { quirkyIssue: QUIRKY_ISSUE } }
    await renderDialog()

    expect(document.body.textContent).toContain('Quirky · Todo')
    expect(document.body.textContent).toContain('Moves QRK-12 to In Progress')
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.bridge.create).toHaveBeenCalledWith({
      tracker: { provider: 'quirky', key: 'QRK-12', url: '', title: 'Fix reattach' },
      orchestratorAgent: 'codex'
    })
    expect(mocks.issuesStartWork).toHaveBeenCalledWith(expect.objectContaining({ kind: 'local' }), {
      id: 'QRK-12',
      ifRevision: 3,
      agent: 'codex',
      session: { agentSessionId: 'session-1' },
      sessionLabel: 'QRK-12 Fix reattach · orchestrator'
    })
    expect(mocks.closeModal).toHaveBeenCalled()
  })

  it('only moves the issue to in progress when the orchestrator has no session yet', async () => {
    createReturnsOrchestrator(null)
    mocks.state = { ...mocks.state, modalData: { quirkyIssue: QUIRKY_ISSUE } }
    await renderDialog()
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.issuesStartWork).not.toHaveBeenCalled()
    expect(mocks.issuesUpdate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'local' }), {
      id: 'QRK-12',
      status: 'in_progress',
      ifRevision: 3
    })
  })

  it('leaves the issue untouched and says so when the orchestrator failed to start', async () => {
    createReturnsOrchestrator('session-1', 'stopped')
    mocks.state = { ...mocks.state, modalData: { quirkyIssue: QUIRKY_ISSUE } }
    await renderDialog()
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.issuesGet).not.toHaveBeenCalled()
    expect(mocks.issuesStartWork).not.toHaveBeenCalled()
    expect(mocks.issuesUpdate).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith(
      'The orchestrator didn’t start, so QRK-12 was left as it was.'
    )
    expect(mocks.closeModal).toHaveBeenCalled()
  })

  it('tells the user the issue was not updated when reading it fails, and still applies the workstream', async () => {
    createReturnsOrchestrator('session-1')
    mocks.issuesGet.mockRejectedValue(new Error('offline'))
    mocks.state = { ...mocks.state, modalData: { quirkyIssue: QUIRKY_ISSUE } }
    await renderDialog()
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.toastError).toHaveBeenCalledWith(
      'The workstream was created, but QRK-12 couldn’t be updated. Update the issue yourself.'
    )
    expect(mocks.issuesStartWork).not.toHaveBeenCalled()
    expect(mocks.issuesUpdate).not.toHaveBeenCalled()
    expect(mocks.applyWorkstream).toHaveBeenCalled()
    expect(mocks.closeModal).toHaveBeenCalled()
  })

  it('records the issue while the orchestrator is still starting', async () => {
    createReturnsOrchestrator('session-1', 'starting')
    mocks.state = { ...mocks.state, modalData: { quirkyIssue: QUIRKY_ISSUE } }
    await renderDialog()
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.issuesStartWork).toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('does not reopen an issue that was completed after the dialog opened', async () => {
    createReturnsOrchestrator('session-1')
    mocks.issuesGet.mockResolvedValue({ issue: { id: 'QRK-12', status: 'done', revision: 5 } })
    mocks.state = { ...mocks.state, modalData: { quirkyIssue: QUIRKY_ISSUE } }
    await renderDialog()
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.bridge.create).toHaveBeenCalled()
    expect(mocks.issuesStartWork).not.toHaveBeenCalled()
    expect(mocks.issuesUpdate).not.toHaveBeenCalled()
  })

  it('does not move an issue to in progress when it was completed and no session exists', async () => {
    createReturnsOrchestrator(null)
    mocks.issuesGet.mockResolvedValue({ issue: { id: 'QRK-12', status: 'done', revision: 5 } })
    mocks.state = { ...mocks.state, modalData: { quirkyIssue: QUIRKY_ISSUE } }
    await renderDialog()
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.issuesUpdate).not.toHaveBeenCalled()
  })

  it('leaves a done issue alone', async () => {
    createReturnsOrchestrator('session-1')
    mocks.issuesGet.mockResolvedValue({ issue: { id: 'QRK-12', status: 'done', revision: 5 } })
    mocks.state = {
      ...mocks.state,
      modalData: { quirkyIssue: { ...QUIRKY_ISSUE, status: 'done' } }
    }
    await renderDialog()
    expect(document.body.textContent).not.toContain('Moves QRK-12 to In Progress')
    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    expect(mocks.bridge.create).toHaveBeenCalled()
    expect(mocks.issuesStartWork).not.toHaveBeenCalled()
    expect(mocks.issuesUpdate).not.toHaveBeenCalled()
  })

  // a Jira key can share a Quirky issue's display id, so only a same-provider link blocks
  it('does not treat a same-key workstream from another tracker as already linked', async () => {
    mocks.state = {
      ...mocks.state,
      modalData: { quirkyIssue: QUIRKY_ISSUE },
      workstreamsById: {
        'ws-jira': {
          id: 'ws-jira',
          name: 'QRK-12 elsewhere',
          archivedAt: null,
          tracker: { provider: 'jira', key: 'QRK-12' },
          home: HOME
        }
      }
    }
    await renderDialog()

    expect(buttonByText('Create workstream').disabled).toBe(false)
  })

  it('reports other failures without closing', async () => {
    mocks.bridge.create.mockRejectedValue(new Error('boom'))
    await renderDialog()
    await typeName('Checkout tax')

    await act(async () => {
      fireEvent.click(buttonByText('Create workstream'))
    })

    await waitFor(() =>
      expect(element('[role="alert"]').textContent).toContain('Couldn’t create the workstream')
    )
    expect(mocks.closeModal).not.toHaveBeenCalled()
  })
})
