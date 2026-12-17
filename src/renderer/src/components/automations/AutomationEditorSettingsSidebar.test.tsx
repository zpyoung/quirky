// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAgentCatalog } from '@/lib/agent-catalog'
import type { AutomationDraft } from './AutomationEditorDialog'
import { AutomationEditorSettingsSidebar } from './AutomationEditorSettingsSidebar'

// Why: only the Agent field is under test; the sibling fields own their own coverage.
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
    <button
      type="button"
      onClick={() =>
        onValueChange({
          agent: 'chat',
          engine: 'claude',
          overrides: {
            model: 'older-sonnet',
            optionValues: { effort: 'high', permissionMode: 'ask' }
          }
        })
      }
    >
      Pick Claude Chat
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

function renderSidebar(onDraftChange: (updater: (d: AutomationDraft) => AutomationDraft) => void) {
  return render(
    <AutomationEditorSettingsSidebar
      repos={[]}
      projectHostSetups={[]}
      automationYamlHooksByRepoKey={{}}
      getAutomationHooksCacheKey={(repoId) => repoId}
      repoMap={new Map()}
      worktrees={[]}
      settings={null}
      draft={DRAFT}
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

afterEach(cleanup)

describe('AutomationEditorSettingsSidebar agent picker', () => {
  it('keeps a saved Chat model and ends terminal reuse when switching to Chat', () => {
    const onDraftChange = vi.fn()
    renderSidebar(onDraftChange)
    fireEvent.click(screen.getByRole('button', { name: 'Pick Claude Chat' }))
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
