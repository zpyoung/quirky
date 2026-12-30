import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import SkillsPage from '@/components/skills/SkillsPage'
import { SkillsNoMatchesState } from '@/components/skills/skills-page-states'
import { SkillFreshnessStatusPill } from '@/components/skills/SkillFreshnessStatusPill'
import { SkillFreshnessUpdateDialog } from '@/components/skills/SkillFreshnessUpdateDialog'
import { consumeSkillFreshnessUpdateDialogRequest } from '@/components/skills/skill-freshness-update-dialog'
import { _resetSkillUpdateRunStore } from '@/components/skills/skill-update-run-store'
import { _skillFreshnessCacheForTests } from '@/hooks/useSkillFreshness'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../src/shared/constants'
import type { SkillDiscoveryResult } from '../../../src/shared/skills'
import type { SkillFreshnessInventory, SkillUpdateRun } from '../../../src/shared/skill-freshness'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import { installAgentBridge, rpcFailure, rpcSuccess, sampleTime, useAgentFixture } from './bot-data'

const home = '/Users/storybook'
const skillName = 'release-checklist'
const homeSource = {
  id: 'claude-home',
  label: 'Claude skills',
  path: `${home}/.claude/skills`,
  sourceKind: 'home',
  owner: 'claude',
  providers: ['claude'],
  exists: true
} satisfies SkillDiscoveryResult['sources'][number]
const skillFilePath = `${homeSource.path}/${skillName}/SKILL.md`

type Scenario =
  | 'discovery'
  | 'empty'
  | 'scanning'
  | 'failure'
  | 'sharing'
  | 'no-matches'
  | 'freshness'
  | 'freshness-failure'
  | 'freshness-current'
  | 'freshness-attention'

function installSkillsFixture(scenario: Scenario, environment: StoryEnvironment): () => void {
  const {
    runtimeEnvironmentCatalogSettled,
    settings,
    updateSettings,
    activeView,
    worktreeNavHistoryIndex
  } = useAppStore.getState()
  const projectSource = {
    id: 'project',
    label: 'Project skills',
    path:
      environment.workspace === 'folder'
        ? '/projects/observatory/.agents/skills'
        : '/worktrees/observatory/.agents/skills',
    sourceKind: 'repo',
    owner: null,
    providers: ['agent-skills'],
    exists: false,
    skippedReason: 'missing'
  } satisfies SkillDiscoveryResult['sources'][number]
  const discovery: SkillDiscoveryResult = {
    scannedAt: sampleTime,
    sources: [homeSource, projectSource],
    skills:
      scenario === 'empty' || (scenario === 'discovery' && environment.data === 'empty')
        ? []
        : [
            {
              id: skillName,
              name: skillName,
              description: 'Collect release checks, verify approvals, and prepare handoff notes.',
              providers: ['claude'],
              sourceKind: 'home',
              sourceLabel: homeSource.label,
              rootPath: homeSource.path,
              directoryPath: `${homeSource.path}/${skillName}`,
              skillFilePath,
              installed: true,
              updatedAt: sampleTime
            }
          ]
  }
  const attention = scenario === 'freshness-attention'
  const current = scenario === 'freshness-current'
  const inventory: SkillFreshnessInventory = {
    schemaVersion: 1,
    scannedAt: sampleTime,
    installations: [
      {
        id: skillName,
        name: skillName,
        rootId: homeSource.id,
        providers: ['claude'],
        sourceKind: 'home',
        sourceLabel: homeSource.label,
        unresolvedPath: skillFilePath,
        resolvedPath: attention ? null : skillFilePath,
        physicalIdentity: attention ? null : skillName,
        topology: attention ? 'broken-link' : 'canonical-copy',
        status: attention ? 'inaccessible' : current ? 'current' : 'outdated',
        currentPackageDigest: 'release-bundle',
        lockSource: 'zpyoung/quirky',
        errorCategory: attention ? 'missing' : null
      }
    ],
    eligibleUpdateNames: attention || current ? [] : [skillName],
    scanIssues: []
  }
  const releases: (() => void)[] = []
  let scanFailed = false
  let clipboard = ''
  let run: SkillUpdateRun = { state: 'idle' }
  const listeners = new Set<(next: SkillUpdateRun) => void>()
  const restoreBridge = installAgentBridge({
    runtime: {
      call: async ({ method }) => {
        if (method !== 'skills.discover') {
          return rpcFailure(`Unavailable in this fixture: ${method}`)
        }
        if (scenario === 'scanning') {
          const { promise, resolve } = Promise.withResolvers<void>()
          releases.push(resolve)
          await promise
        }
        if (scenario === 'failure' && !scanFailed) {
          scanFailed = true
          return rpcFailure('The skill folders could not be read.')
        }
        return rpcSuccess(discovery)
      }
    },
    skills: {
      deleteSupported: async () => false,
      freshnessInventory: async () => {
        if (scenario === 'freshness-failure') {
          throw new Error('Could not read the installed skill version.')
        }
        return inventory
      },
      getUpdateRun: async () => run,
      onUpdateRun: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      startUpdateRun: async (names) => {
        run = {
          state: 'error',
          names,
          finishedAt: sampleTime,
          output: '',
          message: 'Package updates are unavailable in this preview.',
          failedNames: names
        }
        for (const listener of listeners) {
          listener(run)
        }
        return { started: true }
      },
      acknowledgeUpdateRun: async () => {
        run = { state: 'idle' }
        for (const listener of listeners) {
          listener(run)
        }
      }
    },
    shell: { openInFileManager: async () => ({ ok: false, reason: 'not-found' }) },
    ui: {
      writeClipboardText: async (text) => {
        if (clipboard !== text) {
          clipboard = text
        }
      }
    }
  })
  const localSettings = getDefaultSettings(home)
  useAppStore.setState({
    runtimeEnvironmentCatalogSettled: true,
    settings: {
      ...localSettings,
      nativeChatUnsharedSkills: scenario === 'sharing' ? [skillFilePath] : []
    },
    updateSettings: async (patch) => {
      useAppStore.setState((state) => ({
        settings: { ...localSettings, ...state.settings, ...patch }
      }))
    }
  })
  return () => {
    for (const release of releases) {
      release()
    }
    listeners.clear()
    consumeSkillFreshnessUpdateDialogRequest()
    _resetSkillUpdateRunStore()
    _skillFreshnessCacheForTests.reset()
    useAppStore.setState({
      runtimeEnvironmentCatalogSettled,
      settings,
      updateSettings,
      activeView,
      worktreeNavHistoryIndex
    })
    restoreBridge()
  }
}

function SkillsPreview({
  scenario,
  environment
}: {
  scenario: Scenario
  environment: StoryEnvironment
}): React.JSX.Element {
  const ready = useAgentFixture(() => installSkillsFixture(scenario, environment))
  const [noMatches, setNoMatches] = useState(scenario === 'no-matches')
  const freshness = scenario.startsWith('freshness')
  return (
    <div className="flex min-h-64 flex-col bg-background text-foreground">
      {ready ? (
        freshness ? (
          <div className="flex items-center gap-3 p-4">
            <span className="text-sm font-medium">{skillName}</span>
            <SkillFreshnessStatusPill skillName={skillName} />
            <SkillFreshnessUpdateDialog />
          </div>
        ) : noMatches ? (
          <SkillsNoMatchesState onClearFilters={() => setNoMatches(false)} />
        ) : (
          <SkillsPage />
        )
      ) : null}
    </div>
  )
}

const meta = {
  title: 'Agents/Skills',
  component: SkillsPage,
  render: (_args, { globals, id }) => {
    const environment = storyEnvironment(globals)
    return (
      <SkillsPreview
        key={`${id}:${environment.data}:${environment.workspace}`}
        environment={environment}
        scenario="discovery"
      />
    )
  }
} satisfies Meta<typeof SkillsPage>

export default meta

type Story = StoryObj<typeof meta>
const view =
  (scenario: Scenario): Story['render'] =>
  (_args, { globals, id }) => (
    <SkillsPreview key={id} environment={storyEnvironment(globals)} scenario={scenario} />
  )

export const Discovery: Story = {
  async play({ canvas, canvasElement, userEvent }) {
    await expect(canvas.getByRole('heading', { name: 'Skills' })).toBeVisible()
    await expect(await canvas.findByText(skillName)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: '1 source' }))
    const frame = within(canvasElement.ownerDocument.body)
    await waitFor(async () => {
      await expect(frame.getByText('Skill folders')).toBeVisible()
      await expect(frame.getByText('Folder not found')).toBeVisible()
    })
    const folders = frame.getByText('Skill folders')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(folders).not.toBeInTheDocument())
    const search = canvas.getByRole('textbox', { name: 'Search skills' })
    await userEvent.type(search, 'unknown-skill')
    const noMatches = canvas.getByText('No matches')
    await expect(noMatches).toBeVisible()
    const results = within(noMatches.parentElement!)
    await userEvent.click(results.getByRole('button', { name: 'Clear filters' }))
    await expect(canvas.getByText(skillName)).toBeVisible()
  }
}

export const Sharing: Story = {
  render: view('sharing'),
  async play({ canvas, userEvent }) {
    const share = await canvas.findByRole('switch', { name: 'Share with other engines' })
    await expect(share).not.toBeChecked()
    share.focus()
    await userEvent.keyboard(' ')
    await expect(share).toBeChecked()
    await userEvent.keyboard(' ')
    await expect(share).not.toBeChecked()
  }
}

export const Scanning: Story = {
  render: view('scanning'),
  async play({ canvas }) {
    await expect(canvas.getByText('Scanning skills')).toBeVisible()
  }
}

export const Empty: Story = {
  render: view('empty'),
  async play({ canvas }) {
    await expect(await canvas.findByRole('heading', { name: 'No skills found' })).toBeVisible()
  }
}

export const NoMatches: Story = {
  render: view('no-matches'),
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText('No matches')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Clear filters' }))
    await expect(await canvas.findByText(skillName)).toBeVisible()
  }
}

export const DiscoveryFailure: Story = {
  render: view('failure'),
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Could not scan skills')
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(await canvas.findByText(skillName)).toBeVisible()
    await expect(canvas.queryByRole('alert')).not.toBeInTheDocument()
  }
}

export const FreshnessUpdateAvailable: Story = {
  render: view('freshness'),
  async play({ canvas, canvasElement, userEvent }) {
    await expect(await canvas.findByText('Update available')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Details' }))
    const frame = within(canvasElement.ownerDocument.body)
    await waitFor(() =>
      expect(
        within(frame.getByRole('dialog', { name: 'Update skills' })).getByText(skillName)
      ).toBeVisible()
    )
    const dialog = frame.getByRole('dialog', { name: 'Update skills' })
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
  }
}

export const FreshnessCurrent: Story = {
  render: view('freshness-current'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Up to date')).toBeVisible()
  }
}

export const FreshnessNeedsAttention: Story = {
  render: view('freshness-attention'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Review skill')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Details' })).toBeEnabled()
  }
}

export const FreshnessFailure: Story = {
  render: view('freshness-failure'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Check failed')).toBeVisible()
  }
}
