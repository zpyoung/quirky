import React, { type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { SourceControlAgentActionDialogForm } from './SourceControlAgentActionDialogForm'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { Repo } from '../../../../shared/repo-types'

vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  default: ({
    value,
    allowBlankTerminal
  }: {
    value: { agent: string | null }
    allowBlankTerminal?: boolean
  }) =>
    React.createElement('div', {
      'data-agent-value': value.agent ?? '',
      'data-allow-blank': String(allowBlankTerminal === true)
    })
}))

vi.mock('@/components/ui/dialog', () => ({
  DialogFooter: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children)
}))

vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children?: ReactNode }) => React.createElement('div', null, children),
  SelectContent: ({ children }: { children?: ReactNode }) =>
    React.createElement('div', null, children),
  SelectItem: ({ children, value }: { children?: ReactNode; value: string }) =>
    React.createElement('div', { 'data-select-item': value }, children),
  SelectTrigger: ({ children }: { children?: ReactNode }) =>
    React.createElement('button', null, children),
  SelectValue: () => React.createElement('span')
}))

vi.mock('../source-control/SourceControlActionVariableChips', () => ({
  SourceControlActionVariableChips: ({
    variablePreviews
  }: {
    variablePreviews?: Partial<Record<string, string>>
  }) =>
    React.createElement('div', {
      'data-variable-previews': JSON.stringify(variablePreviews ?? {})
    })
}))

function renderForm(
  overrides: Partial<React.ComponentProps<typeof SourceControlAgentActionDialogForm>> = {}
): string {
  return renderToStaticMarkup(
    React.createElement(SourceControlAgentActionDialogForm, {
      actionId: 'resolveConflicts',
      baseCommandInput: 'Resolve the merge conflicts reported for this pull request.',
      agentScopeNote: null,
      agentOptions: [],
      selectedAgent: 'codex',
      selectedPiBolt: false,
      allowPiBolt: true,
      statusCopy: null,
      agentArgsApply: true,
      launchOptions: {},
      commandTemplate: '{basePrompt}',
      savedCommandInputTemplate: '{basePrompt}',
      saveLaunchRecipe: true,
      saveTargetValue: 'global',
      saveTargets: [
        { value: 'none', label: "Don't save" },
        { value: 'global', label: 'All repositories' }
      ],
      settings: null,
      repo: null,
      canSaveAgentDefault: true,
      deliveryPlan: { status: 'idle' },
      canStart: true,
      isStarting: false,
      startLabel: 'Start agent',
      onSelectedAgentChange: () => {},
      onLaunchOverridesChange: () => {},
      onCommandTemplateChange: () => {},
      onSaveLaunchRecipeChange: () => {},
      onSaveAgentDefaultChange: () => {},
      onCancel: () => {},
      onStart: () => {},
      ...overrides
    })
  )
}

function settingsWithSavedGlobalRecipe(): GlobalSettings {
  return {
    sourceControlAi: {
      enabled: true,
      agentId: 'codex',
      selectedModelByAgent: {},
      selectedThinkingByModel: {},
      customAgentCommand: '',
      instructionsByOperation: {},
      actions: {
        resolveConflicts: {
          agentId: 'codex',
          commandInputTemplate: '{basePrompt}'
        }
      }
    }
  } as unknown as GlobalSettings
}

const repoWithoutSavedRecipe = {
  id: 'repo-1',
  sourceControlAi: { enabled: true }
} satisfies Pick<Repo, 'id' | 'sourceControlAi'>

describe('SourceControlAgentActionDialogForm', () => {
  it('passes the base prompt preview to the variable chip hover content', () => {
    const markup = renderForm()

    expect(markup).toContain('Resolve the merge conflicts reported for this pull request.')
  })

  it('offers agents only, since an action cannot start without one', () => {
    expect(renderForm()).toContain('data-allow-blank="false"')
  })

  it('checks already-saved copy against the selected save target', () => {
    const settings = settingsWithSavedGlobalRecipe()
    const saveTargets = [
      { value: 'none', label: "Don't save" },
      { value: 'repo', label: 'This repository' },
      { value: 'global', label: 'All repositories' }
    ]

    const globalMarkup = renderForm({
      settings,
      repo: repoWithoutSavedRecipe,
      saveTargets,
      saveTargetValue: 'global'
    })
    const repoMarkup = renderForm({
      settings,
      repo: repoWithoutSavedRecipe,
      saveTargets,
      saveTargetValue: 'repo'
    })

    expect(globalMarkup).toContain('Launch recipe already saved')
    expect(globalMarkup).not.toContain('Save &amp; start agent')
    expect(repoMarkup).not.toContain('Launch recipe already saved')
    expect(repoMarkup).toContain('Save &amp; start agent')
  })

  it('surfaces a diverging repo override alongside the save controls', () => {
    const markup = renderForm({
      agentScopeNote: { effectiveAgentLabel: 'Codex', globalAgentLabel: 'Claude' }
    })

    expect(markup).toContain('overrides your global default (Claude)')
    expect(markup).toContain('currently runs Codex')
  })

  it('omits the scope note when there is no diverging repo override', () => {
    const markup = renderForm({ agentScopeNote: null })

    expect(markup).not.toContain('overrides your global default')
  })

  it('omits the scope note when the save controls are hidden', () => {
    const markup = renderForm({
      agentScopeNote: { effectiveAgentLabel: 'Codex', globalAgentLabel: 'Claude' },
      canSaveAgentDefault: false
    })

    expect(markup).not.toContain('overrides your global default')
  })
})

describe('CLI arguments field applicability', () => {
  // Why: aider carries no session-option catalog, so the field renders directly
  // instead of behind the catalog-only "Advanced" collapsible.
  it('offers the field when the launch would apply the arguments', () => {
    const markup = renderForm({ agentArgsApply: true, selectedAgent: 'aider' })

    expect(markup).toContain('source-control-agent-agent-args')
    expect(markup).toContain('CLI arguments')
  })

  // Why: absent, not disabled — a structured native chat session reads no CLI arguments,
  // so the dialog must not show a control that launch would drop.
  it('leaves the field out entirely when they would not apply', () => {
    const markup = renderForm({ agentArgsApply: false, selectedAgent: 'aider' })

    expect(markup).not.toContain('source-control-agent-agent-args')
    expect(markup).not.toContain('CLI arguments')
  })
})

describe('Pi-Bolt pick', () => {
  // Why: a chat session reads no CLI arguments and saves no terminal recipe,
  // so neither control may appear for a Pi-Bolt pick even if the retained
  // terminal pick would have offered both.
  it('hides CLI arguments and the save-recipe controls', () => {
    const markup = renderForm({ selectedPiBolt: true, agentArgsApply: true })

    expect(markup).not.toContain('source-control-agent-agent-args')
    expect(markup).not.toContain('CLI arguments')
    expect(markup).not.toContain('Save this prompt')
    expect(markup).not.toContain('Save &amp; start agent')
    expect(markup).toContain('Start agent')
  })

  it('keeps CLI arguments and save controls for a terminal pick', () => {
    const markup = renderForm({
      selectedPiBolt: false,
      agentArgsApply: true,
      selectedAgent: 'aider'
    })

    expect(markup).toContain('source-control-agent-agent-args')
    expect(markup).toContain('Save &amp; start agent')
  })
})
