// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/constants'
import {
  BUG_FIX_STARTER_YAML,
  FEATURE_STARTER_YAML
} from '../../../../../shared/fork-workstreams/pipeline-starters'
import { parsePipelineYaml } from '../../../../../shared/fork-workstreams/pipeline-yaml'
import type {
  PipelineDefinition,
  PipelineLibraryEntry
} from '../../../../../shared/fork-workstreams/workstream-pipeline-types'
import type { WorkstreamsBridge } from '../../../../../shared/fork-workstreams/workstreams-bridge-contract'

const mocks = vi.hoisted(() => {
  const discoverSkills = vi.fn(async () => ({
    skills: [{ name: 'systematic-debugging' }, { name: 'brainstorming' }]
  }))
  const hoisted: {
    bridge: Partial<WorkstreamsBridge> | null
    discoverSkills: typeof discoverSkills
  } = {
    bridge: null,
    discoverSkills
  }
  return hoisted
})

vi.mock('@monaco-editor/react', () => ({
  default: (props: {
    defaultValue?: string
    ariaLabel?: string
    options?: { ariaLabel?: string }
    onChange?: (val: string) => void
  }) => (
    <textarea
      data-testid="mock-monaco-editor"
      aria-label={props.options?.ariaLabel ?? props.ariaLabel ?? 'YAML editor'}
      defaultValue={props.defaultValue ?? ''}
      onChange={(event) => props.onChange?.(event.target.value)}
    />
  ),
  loader: { config: vi.fn() }
}))

vi.mock('@/lib/monaco-setup', () => ({ monaco: {} }))

vi.mock(import('@/i18n/i18n'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    translate: (_key: string, fallback: string, params?: Record<string, unknown>) =>
      params
        ? fallback.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(params[k] ?? ''))
        : fallback
  }
})

vi.mock('@/store', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      settings: getDefaultSettings('/tmp'),
      editorFontZoomLevel: 0,
      runtimeEnvironmentCatalogSettled: true,
      runtimeEnvironments: []
    })
}))

vi.mock('@/runtime/runtime-skills-client', () => ({
  discoverSkillsForRuntimeTarget: mocks.discoverSkills
}))

vi.mock('@/fork-workstreams/workstreams-bridge-access', () => ({
  getWorkstreamsBridge: () => mocks.bridge
}))

import { buildSettingsNavigationMetadata } from '@/hooks/useSettingsNavigationMetadata'
import { isSettingsNavigationTarget } from '@/lib/settings-navigation-types'
import { PipelinesSettingsSection } from './PipelinesSettingsSection'

function makeEntry(id: string, rawYaml: string): PipelineLibraryEntry {
  const parsed = parsePipelineYaml(id, rawYaml)
  return {
    id,
    filePath: `/tmp/quirky/pipelines/${id}.yaml`,
    rawYaml,
    valid: parsed.issues.length === 0,
    definition: parsed.definition,
    issues: parsed.issues,
    updatedAt: '2026-12-07T00:00:00.000Z'
  }
}

function setupBridge(entries: PipelineLibraryEntry[]) {
  const pipelineList = vi.fn(async () => ({ pipelines: entries }))
  const pipelineSaveDefinition = vi.fn(
    async ({ id, definition }: { id: string; definition: PipelineDefinition }) => ({
      pipeline: {
        ...entries.find((e) => e.id === id)!,
        definition,
        valid: true,
        issues: []
      }
    })
  )
  const pipelineSaveYaml = vi.fn(async ({ id, rawYaml }: { id: string; rawYaml: string }) => ({
    pipeline: makeEntry(id, rawYaml)
  }))
  const pipelineCreate = vi.fn(async ({ id, name }: { id: string; name: string }) => ({
    pipeline: makeEntry(
      id,
      FEATURE_STARTER_YAML.replace('id: feature', `id: ${id}`).replace(
        'name: Feature',
        `name: ${name}`
      )
    )
  }))
  mocks.bridge = {
    pipelineList,
    pipelineSaveDefinition,
    pipelineSaveYaml,
    pipelineCreate,
    onPipelinesChanged: () => () => {}
  }
  return { pipelineList, pipelineSaveDefinition, pipelineSaveYaml, pipelineCreate }
}

describe('PipelinesSettingsSection', () => {
  beforeEach(() => {
    mocks.bridge = null
    mocks.discoverSkills.mockClear()
  })

  afterEach(() => {
    cleanup()
  })

  it('registers pipelines in workflow settings navigation after automations', () => {
    expect(isSettingsNavigationTarget({ pane: 'pipelines', repoId: null })).toBe(true)
    const workflowSections = buildSettingsNavigationMetadata({
      isMac: false,
      isWindows: false,
      isWebClient: false,
      repos: []
    }).filter((section) => section.group === 'workflows')
    expect(workflowSections[0]?.id).toBe('automations')
    const pipelinesSection = workflowSections.find((section) => section.id === 'pipelines')
    expect(pipelinesSection?.group).toBe('workflows')
    expect(pipelinesSection?.title).toBe('Pipelines')
  })

  it('renders clean fallback when pipelines capability is absent', async () => {
    mocks.bridge = null
    render(<PipelinesSettingsSection />)
    expect(
      await screen.findByText('Workstream pipelines are not available on this host.')
    ).toBeInTheDocument()
  })

  it('renders form view with tabs, meta, canvas nodes/diamonds/skip arcs, no list view, and docked popover', async () => {
    const user = userEvent.setup()
    setupBridge([
      makeEntry('bug-fix', BUG_FIX_STARTER_YAML),
      makeEntry('feature', FEATURE_STARTER_YAML)
    ])

    const { container } = render(<PipelinesSettingsSection />)

    await screen.findByRole('tab', { name: /Bug fix/ })
    expect(screen.getByRole('tab', { name: /Feature/ })).toBeInTheDocument()

    // Meta fields
    expect(screen.getByLabelText('Name')).toHaveValue('Bug fix')
    expect(screen.getByText('/tmp/quirky/pipelines/bug-fix.yaml')).toBeInTheDocument()
    expect(screen.getByLabelText('Description')).toHaveValue(
      'Reproduce with a failing test, fix it, simplify, review, and open a draft PR.'
    )

    // Canvas renders single-agent rounds (Simplify), the review-kind node (Review), gate diamonds, skip arcs
    const simplifyStage = container.querySelector('[data-stage-id="simplify"]')
    expect(simplifyStage).not.toBeNull()
    expect(container.querySelector('[data-node-kind="single-agent"]')).not.toBeNull()
    expect(container.querySelector('[data-node-kind="review"]')).not.toBeNull()
    expect(container.querySelector('[data-gate-stage-id="reproduce"]')).not.toBeNull()
    expect(container.querySelector('[data-skip-stage-id="simplify"]')).not.toBeNull()

    // Explicitly no "Pipeline as a list" view
    expect(screen.queryByText(/Pipeline as a list/i)).not.toBeInTheDocument()

    // Clicking the Review node opens the docked popover on the Lenses tab
    const reviewNode = container.querySelector('[data-node-kind="review"]')!
    await user.click(reviewNode)

    const popover = screen.getByRole('dialog', { name: 'Stage settings' })
    expect(popover).toBeInTheDocument()
    expect(within(popover).getByRole('tab', { name: 'Lenses' })).toHaveAttribute(
      'aria-selected',
      'true'
    )

    // Escape closes popover
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Stage settings' })).not.toBeInTheDocument()
  })

  it.each([
    {
      host: 'lists plugin-qualified names from the pipeline host',
      stageSkills: async () => ({ skills: ['quirk:brainstorming'] }),
      expected: 'quirk:brainstorming'
    },
    {
      host: 'falls back to skill discovery on a host without pipeline.stageSkills',
      stageSkills: async () => {
        throw Object.assign(new Error('unknown method'), { code: 'method_not_found' })
      },
      expected: 'systematic-debugging'
    }
  ])('stage skill dropdown $host', async ({ stageSkills, expected }) => {
    const user = userEvent.setup()
    setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])
    mocks.bridge = { ...mocks.bridge, pipelineStageSkills: stageSkills }

    const { container } = render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })
    await user.click(container.querySelector('[data-stage-id="reproduce"]')!)
    const popover = screen.getByRole('dialog', { name: 'Stage settings' })
    await user.click(within(popover).getByRole('combobox', { name: 'Skill' }))

    expect(await screen.findByRole('option', { name: expected })).toBeInTheDocument()
  })

  it('supports Instructions Interactive switch, cast visibility rules, and Limits tab', async () => {
    const user = userEvent.setup()
    setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])

    const { container } = render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })

    // Open standard stage (Reproduce)
    await user.click(container.querySelector('[data-stage-id="reproduce"]')!)
    const popover = screen.getByRole('dialog', { name: 'Stage settings' })

    const interactiveSwitch = within(popover).getByRole('switch', { name: 'Interactive' })
    expect(interactiveSwitch).toHaveAttribute('aria-checked', 'false')
    await user.click(interactiveSwitch)
    expect(interactiveSwitch).toHaveAttribute('aria-checked', 'true')

    // Non-rounds stage shows stage-level Cast & Continue previous session
    expect(within(popover).getByRole('button', { name: 'Customize cast' })).toBeInTheDocument()
    expect(
      within(popover).getByRole('switch', { name: 'Continue previous session' })
    ).toBeInTheDocument()

    // Switch to Limits tab and validate softMinutes < hardMinutes
    await user.click(within(popover).getByRole('tab', { name: 'Limits' }))
    const softInput = within(popover).getByLabelText('Soft limit (minutes)')
    await user.clear(softInput)
    await user.type(softInput, '90')
    fireEvent.blur(softInput)

    expect(
      within(popover).getByText('limits.softMinutes must be strictly less than limits.hardMinutes.')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })

  it('validates Gate failedTestPattern regex and switches Rounds mode', async () => {
    const user = userEvent.setup()
    setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])

    const { container } = render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })

    // Open Reproduce Gate tab
    await user.click(container.querySelector('[data-gate-stage-id="reproduce"]')!)
    const popover = screen.getByRole('dialog', { name: 'Stage settings' })
    expect(within(popover).getByRole('tab', { name: 'Gate' })).toHaveAttribute(
      'aria-selected',
      'true'
    )

    const patternInput = within(popover).getByLabelText('Failed test pattern')
    await user.type(patternInput, '[[unclosed')
    expect(patternInput).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    await user.clear(patternInput)
    await user.type(patternInput, 'FAIL\\s+')
    expect(patternInput).toHaveAttribute('aria-invalid', 'false')
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled()

    // Switch to Rounds tab, turn on rounds, and switch between Check then fix and Single agent
    await user.click(within(popover).getByRole('tab', { name: 'Rounds' }))
    await user.click(within(popover).getByRole('switch', { name: 'Run in rounds' }))

    // Stage-level cast hidden on Instructions tab once rounds enabled
    await user.click(within(popover).getByRole('tab', { name: 'Instructions' }))
    expect(
      within(popover).queryByRole('switch', { name: 'Continue previous session' })
    ).not.toBeInTheDocument()

    await user.click(within(popover).getByRole('tab', { name: 'Rounds' }))
    expect(within(popover).getByText('Check')).toBeInTheDocument()
    expect(within(popover).getByText('Fix')).toBeInTheDocument()

    await user.click(within(popover).getByRole('radio', { name: 'Single agent' }))
    expect(within(popover).getByText('Agent')).toBeInTheDocument()
    expect(within(popover).queryByText('finds issues')).not.toBeInTheDocument()
  })

  it('surfaces SC-15 invalid pipeline state across tab, banner, canvas, popover, and Save button', async () => {
    const user = userEvent.setup()
    const invalidYaml = BUG_FIX_STARTER_YAML.replace('attempts: 3', 'attempts: 0')
    const { pipelineSaveDefinition } = setupBridge([makeEntry('bug-fix', invalidYaml)])

    const { container } = render(<PipelinesSettingsSection />)

    // Tab error dot
    const bugFixTab = await screen.findByRole('tab', { name: /Bug fix/ })
    expect(within(bugFixTab).getByLabelText('has errors')).toBeInTheDocument()

    // Validation banner
    const banner = screen.getByRole('alert')
    expect(banner).toHaveTextContent('bug-fix.yaml has 1 error.')
    expect(banner).toHaveTextContent('Stage 1 · Reproduce · gate: attempts must be 1–10 (got 0).')

    // Canvas stage outlined in red with "1 error"
    const reproduceStage = container.querySelector('[data-stage-id="reproduce"]')!
    expect(reproduceStage).toHaveAttribute('data-invalid', 'true')
    expect(reproduceStage).toHaveTextContent('1 error')

    // Save disabled
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    // Clicking Reproduce gate opens Gate tab with error dot and field error
    await user.click(container.querySelector('[data-gate-stage-id="reproduce"]')!)
    const popover = screen.getByRole('dialog', { name: 'Stage settings' })
    const gateTab = within(popover).getByRole('tab', { name: /Gate/ })
    expect(within(gateTab).getByLabelText('has an error')).toBeInTheDocument()
    expect(within(popover).getByText('Must be 1–10')).toBeInTheDocument()

    // Fix attempts to 3 -> errors clear and Save enables
    const attemptsInput = within(popover).getByLabelText('Attempts before asking you')
    await user.clear(attemptsInput)
    await user.type(attemptsInput, '3')
    fireEvent.blur(attemptsInput)

    expect(screen.queryByText('bug-fix.yaml has 1 error.')).not.toBeInTheDocument()
    const saveButton = screen.getByRole('button', { name: 'Save' })
    expect(saveButton).toBeEnabled()
    await user.click(saveButton)
    await waitFor(() => expect(pipelineSaveDefinition).toHaveBeenCalledOnce())
  })

  it('toggles between Form and YAML view and syncs YAML edits', async () => {
    const user = userEvent.setup()
    const { pipelineSaveYaml } = setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])

    render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })

    await user.click(screen.getByRole('radio', { name: 'YAML' }))
    const yamlEditor = screen.getByTestId('mock-monaco-editor')
    expect(yamlEditor).toHaveValue(BUG_FIX_STARTER_YAML)

    // Edit YAML directly to set an invalid attempts value
    fireEvent.change(yamlEditor, {
      target: { value: BUG_FIX_STARTER_YAML.replace('attempts: 3', 'attempts: 0') }
    })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    // Fix YAML and save via pipelineSaveYaml
    fireEvent.change(yamlEditor, {
      target: { value: BUG_FIX_STARTER_YAML.replace('Bug fix', 'Bug fix v2') }
    })
    const saveButton = screen.getByRole('button', { name: 'Save' })
    expect(saveButton).toBeEnabled()
    await user.click(saveButton)
    await waitFor(() => expect(pipelineSaveYaml).toHaveBeenCalledOnce())
  })

  it('opens New pipeline modal with Feature, Bug fix, and Blank starters and creates pipeline', async () => {
    const user = userEvent.setup()
    const { pipelineCreate } = setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])

    render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })

    await user.click(screen.getByRole('button', { name: 'New pipeline' }))
    const dialog = screen.getByRole('dialog', { name: 'New pipeline' })

    const featureCard = within(dialog).getByRole('button', { name: /Feature/ })
    const bugFixCard = within(dialog).getByRole('button', { name: /Bug fix/ })
    const blankCard = within(dialog).getByRole('button', { name: /Blank/ })
    expect(featureCard).toBeInTheDocument()
    expect(bugFixCard).toBeInTheDocument()
    expect(blankCard).toBeInTheDocument()

    await user.click(bugFixCard)
    const nameInput = within(dialog).getByLabelText('Name')
    await user.clear(nameInput)
    await user.type(nameInput, 'Hotfix')

    expect(within(dialog).getByLabelText('File ID')).toHaveValue('hotfix')

    await user.click(within(dialog).getByRole('button', { name: 'Create pipeline' }))
    await waitFor(() =>
      expect(pipelineCreate).toHaveBeenCalledWith({
        id: 'hotfix',
        name: 'Hotfix',
        starter: 'bug-fix'
      })
    )
  })

  it('adds, reorders, removes stages on canvas, clicks skip arc, and manages cast fallbacks', async () => {
    const user = userEvent.setup()
    setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])

    const { container } = render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })

    // Clicking skip arc opens Skip tab
    await user.click(container.querySelector('[data-skip-stage-id="simplify"]')!)
    const popover = screen.getByRole('dialog', { name: 'Stage settings' })
    expect(within(popover).getByRole('tab', { name: 'Skip' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await user.click(within(popover).getByRole('button', { name: 'Close' }))

    // Add a stage via canvas toolbar
    await user.click(screen.getByRole('button', { name: 'Stage' }))
    await user.click(await screen.findByRole('menuitem', { name: /Standard stage/ }))
    const newPopover = screen.getByRole('dialog', { name: 'Stage settings' })
    expect(within(newPopover).getByLabelText('Stage name')).toHaveValue('Stage 6')

    // Customize cast & add fallback
    await user.click(within(newPopover).getByRole('button', { name: 'Customize cast' }))
    await user.click(within(newPopover).getByRole('button', { name: 'Add fallback' }))
    expect(newPopover.querySelectorAll('[data-cast-row]')).toHaveLength(2)

    // Reorder fallback up
    await user.click(within(newPopover).getByRole('button', { name: 'Move cast 2 up' }))
    expect(newPopover.querySelectorAll('[data-cast-row]')).toHaveLength(2)

    // Move stage earlier & delete added stage
    await user.click(within(newPopover).getByRole('button', { name: 'Move stage earlier' }))
    await user.click(within(newPopover).getByRole('button', { name: 'Delete stage' }))
    expect(screen.queryByRole('dialog', { name: 'Stage settings' })).not.toBeInTheDocument()
  })

  it('offers four add-stage entries and the SDD preset inserts a task graph then a review stage', async () => {
    const user = userEvent.setup()
    setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])

    const { container } = render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })

    await user.click(screen.getByRole('button', { name: 'Stage' }))
    const entries = await screen.findAllByRole('menuitem')
    expect(entries.map((entry) => entry.textContent)).toEqual([
      expect.stringContaining('Standard stage'),
      expect.stringContaining('Task graph'),
      expect.stringContaining('Review'),
      expect.stringContaining('SDD preset')
    ])

    await user.click(screen.getByRole('menuitem', { name: /SDD preset/ }))

    const taskGraphNode = container.querySelector('[data-node-kind="task-graph"]')!
    // the Bug-fix starter already has a review stage; the preset's review node comes last
    const reviewNode = Array.from(container.querySelectorAll('[data-node-kind="review"]')).at(-1)!
    expect(taskGraphNode).not.toBeNull()
    expect(reviewNode).not.toBeNull()
    expect(taskGraphNode.compareDocumentPosition(reviewNode)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(taskGraphNode).toHaveAccessibleName(/Task graph · width 4 · checkpoints on/)
    expect(reviewNode).toHaveAccessibleName(/Review · 3 lenses · ≤ LOW · cap 5/)

    const popover = screen.getByRole('dialog', { name: 'Stage settings' })
    expect(within(popover).getByRole('tab', { name: 'Tasks' })).toHaveAttribute(
      'aria-selected',
      'true'
    )

    await user.click(screen.getByRole('radio', { name: 'YAML' }))
    expect(screen.getByDisplayValue(/taskContracts/)).toBeInTheDocument()
    expect(screen.getByDisplayValue(/task-contracts\.json/)).toBeInTheDocument()
  })

  it('shows kind-specific tabs for review and task graph stages instead of Rounds and Gate', async () => {
    const user = userEvent.setup()
    setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])

    const { container } = render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })

    await user.click(screen.getByRole('button', { name: 'Stage' }))
    await user.click(await screen.findByRole('menuitem', { name: /^Review/ }))

    const popover = screen.getByRole('dialog', { name: 'Stage settings' })
    expect(within(popover).getByRole('tab', { name: 'Lenses' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    expect(within(popover).getByRole('tab', { name: 'Exit' })).toBeInTheDocument()
    expect(within(popover).queryByRole('tab', { name: 'Rounds' })).not.toBeInTheDocument()
    expect(within(popover).queryByRole('tab', { name: 'Gate' })).not.toBeInTheDocument()

    await user.click(within(popover).getByRole('tab', { name: 'Exit' }))
    expect(within(popover).getByLabelText('Highest severity allowed open')).toBeInTheDocument()
    expect(
      within(popover).getByRole('switch', { name: 'Later rounds review the fix delta' })
    ).toHaveAttribute('aria-checked', 'true')

    await user.click(container.querySelector('[data-stage-id="reproduce"]')!)
    const standardPopover = screen.getByRole('dialog', { name: 'Stage settings' })
    expect(within(standardPopover).getByRole('tab', { name: 'Rounds' })).toBeInTheDocument()
    expect(within(standardPopover).queryByRole('tab', { name: 'Lenses' })).not.toBeInTheDocument()
  })

  it('keeps a task graph stage valid when CI gates are toggled and restores the command', async () => {
    const user = userEvent.setup()
    setupBridge([makeEntry('bug-fix', BUG_FIX_STARTER_YAML)])

    render(<PipelinesSettingsSection />)
    await screen.findByRole('tab', { name: /Bug fix/ })

    await user.click(screen.getByRole('button', { name: 'Stage' }))
    await user.click(await screen.findByRole('menuitem', { name: /^Task graph/ }))

    const popover = screen.getByRole('dialog', { name: 'Stage settings' })
    await user.click(within(popover).getByRole('switch', { name: 'Run gates on CI' }))
    expect(within(popover).queryByLabelText('Full suite (final gate)')).not.toBeInTheDocument()
    expect(within(popover).getByLabelText('CI workflow')).toBeInTheDocument()
    await user.type(within(popover).getByLabelText('CI workflow'), 'ci.yml')
    expect(within(popover).queryByRole('alert')).not.toBeInTheDocument()

    await user.click(within(popover).getByRole('switch', { name: 'Run gates on CI' }))
    expect(within(popover).getByLabelText('Full suite (final gate)')).toHaveValue('pnpm test')
    expect(within(popover).queryByRole('alert')).not.toBeInTheDocument()
  })
})
