// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAgentCatalog } from '@/lib/agent-catalog'
import type { AutomationDraft } from './AutomationEditorDialog'
import { AutomationEditorSettingsSidebar } from './AutomationEditorSettingsSidebar'
import { PI_BOLT_AGENT_ID } from '../../../../shared/plugins/pi-bolt-agent-id'

// Why: only the Agent field is under test; the sibling fields own their own coverage.
const pickerPick = vi.hoisted(() => ({
  current: {
    agent: 'chat',
    engine: 'claude',
    overrides: {
      model: 'older-sonnet',
      optionValues: { effort: 'high', permissionMode: 'ask' }
    }
  } as unknown
}))
vi.mock('./AutomationProjectCombobox', () => ({ default: () => null }))
vi.mock('./AutomationWorkspaceField', () => ({ AutomationWorkspaceField: () => null }))
vi.mock('./AutomationSessionField', () => ({ AutomationSessionField: () => null }))
vi.mock('./AutomationSchedulePicker', () => ({ AutomationSchedulePicker: () => null }))
vi.mock('./AutomationMissedRunGraceField', () => ({ AutomationMissedRunGraceField: () => null }))
vi.mock('./AutomationPrecheckFields', () => ({ AutomationPrecheckFields: () => null }))
vi.mock('./AutomationSetupDecisionField', () => ({ AutomationSetupDecisionField: () => null }))
vi.mock('./AutomationDestinationField', () => ({ AutomationDestinationField: () => null }))
vi.mock('./AutomationExtraAgentArgsField', () => ({ AutomationExtraAgentArgsField: () => null }))
vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  default: ({ onValueChange }: { onValueChange: (pick: unknown) => void }) => (
    <button type="button" onClick={() => onValueChange(pickerPick.current)}>
      Pick agent
    </button>
  )
}))

const DRAFT: AutomationDraft = {
  name: '',
  prompt: '',
  agentId: 'codex',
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

function renderSidebar(
  onDraftChange: (updater: (d: AutomationDraft) => AutomationDraft) => void,
  draft: AutomationDraft = DRAFT
) {
  return render(
    <AutomationEditorSettingsSidebar
      repos={[]}
      projectHostSetups={[]}
      automationYamlHooksByRepoKey={{}}
      getAutomationHooksCacheKey={(repoId) => repoId}
      repoMap={new Map()}
      worktrees={[]}
      settings={null}
      draft={draft}
      visibleAgents={getAgentCatalog()}
      launchOverridesGate="supported"
      allowChat
      pickerTriggerClassName=""
      segmentedGroupClassName=""
      segmentedItemClassName=""
      onProjectChange={vi.fn()}
      onDraftChange={onDraftChange}
      onSetupDecisionTouched={vi.fn()}
    />
  )
}

afterEach(() => {
  cleanup()
  pickerPick.current = {
    agent: 'chat',
    engine: 'claude',
    overrides: {
      model: 'older-sonnet',
      optionValues: { effort: 'high', permissionMode: 'ask' }
    }
  }
})

describe('AutomationEditorSettingsSidebar agent picker', () => {
  it('offers Pi-Bolt as a chat engine and clears terminal extras', () => {
    pickerPick.current = {
      agent: 'chat',
      engine: PI_BOLT_AGENT_ID,
      overrides: { model: 'pi-bolt-model', optionValues: { effort: 'high' } }
    }
    const onDraftChange = vi.fn()
    renderSidebar(onDraftChange, { ...DRAFT, extraAgentArgs: '--model opus' })
    fireEvent.click(screen.getByRole('button', { name: 'Pick agent' }))
    const update = onDraftChange.mock.calls[0][0]
    expect(update({ ...DRAFT, extraAgentArgs: '--model opus', reuseSession: true })).toMatchObject({
      agentId: PI_BOLT_AGENT_ID,
      launchSurface: 'chat',
      extraAgentArgs: '',
      reuseSession: false,
      launchOverrides: { model: 'pi-bolt-model', optionValues: { effort: 'high' } }
    })
  })

  it('refuses a terminal Pi-Bolt pick instead of converting it to a CLI launch', () => {
    pickerPick.current = { agent: PI_BOLT_AGENT_ID }
    const onDraftChange = vi.fn()
    renderSidebar(onDraftChange)
    fireEvent.click(screen.getByRole('button', { name: 'Pick agent' }))
    expect(onDraftChange).not.toHaveBeenCalled()
  })

  it('keeps a saved Chat model and ends terminal reuse when switching to Chat', () => {
    const onDraftChange = vi.fn()
    renderSidebar(onDraftChange)
    fireEvent.click(screen.getByRole('button', { name: 'Pick agent' }))
    const update = onDraftChange.mock.calls[0][0]
    expect(update({ ...DRAFT, reuseSession: true })).toMatchObject({
      agentId: 'claude',
      launchSurface: 'chat',
      reuseSession: false,
      launchOverrides: {
        model: 'older-sonnet',
        optionValues: { effort: 'high', permissionMode: 'ask' }
      }
    })
  })
})
