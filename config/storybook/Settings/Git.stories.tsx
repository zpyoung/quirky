import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { CommitMessageAiPane } from '@/components/settings/CommitMessageAiPane'
import { GitPane } from '@/components/settings/GitPane'
import { GitProviderApiBudgetPane } from '@/components/settings/GitProviderApiBudgetPane'
import { useAppStore } from '@/store'
import { normalizeSourceControlAiSettings } from '../../../src/shared/source-control-ai'
import type { SourceControlAiSettingsPatch } from '../../../src/shared/source-control-ai-types'
import type { RuntimeClientTarget } from '../../../src/shared/runtime-client-target'
import type { GetRateLimitResult } from '../../../src/shared/github/rate-limit-types'
import type { GetGitLabRateLimitResult } from '../../../src/shared/gitlab-types'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  pending,
  runtimeFixture,
  updateWorkflowSettings,
  useWorkflowSettings
} from './workflow-data'

const meta = {
  title: 'Settings/Git & Source Control',
  parameters: { layout: 'padded' },
  decorators: [
    (Story) => (
      <div className="mx-auto max-w-3xl">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

type GitState =
  | 'default'
  | 'custom-prefix'
  | 'invalid-prefix'
  | 'ai-enabled'
  | 'ai-disabled'
  | 'budgets'
  | 'budgets-loading'
  | 'budgets-unavailable'
  | 'no-headers'
const local: RuntimeClientTarget = { kind: 'local' }

async function writeAiSettings(patch: SourceControlAiSettingsPatch): Promise<void> {
  const settings = useAppStore.getState().settings
  if (!settings) {
    return
  }
  const current = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  await updateWorkflowSettings({
    sourceControlAi: { ...current, ...(typeof patch === 'function' ? patch(current) : patch) }
  })
}

function GitWorkflow({ state, environment }: { state: GitState; environment: StoryEnvironment }) {
  const settings = useWorkflowSettings(() => {
    const github: GetRateLimitResult = {
      ok: true,
      snapshot: {
        core: { limit: 5000, remaining: 4128, resetAt: 1 },
        search: { limit: 30, remaining: 8, resetAt: 1 },
        graphql: { limit: 5000, remaining: 19, resetAt: 1 },
        fetchedAt: 1000
      }
    }
    const gitlab: GetGitLabRateLimitResult = {
      ok: true,
      snapshot: {
        rest: state === 'no-headers' ? null : { limit: 2000, remaining: 827, resetAt: null },
        host: 'git.example.test',
        fetchedAt: 1000
      }
    }
    const failed = new Set<string>()
    return {
      environment,
      settings: {
        branchPrefix:
          state === 'custom-prefix' || state === 'invalid-prefix' ? 'custom' : 'git-username',
        branchPrefixCustom: state === 'invalid-prefix' ? 'code review' : 'review',
        sourceControlAi: {
          ...normalizeSourceControlAiSettings(undefined, undefined),
          enabled: state !== 'ai-disabled'
        }
      },
      api: {
        runtime: runtimeFixture((method) => {
          if (method !== 'github.rateLimit' && method !== 'gitlab.rateLimit') {
            throw new Error(`Unexpected fixture request: ${method}`)
          }
          if (state === 'budgets-loading') {
            return pending()
          }
          if (state === 'budgets-unavailable' && !failed.has(method)) {
            failed.add(method)
            return { ok: false, error: 'Fixture CLI is unavailable' }
          }
          return method === 'github.rateLimit' ? github : gitlab
        })
      }
    }
  })
  if (!settings) {
    return null
  }
  if (state.startsWith('ai-')) {
    return (
      <CommitMessageAiPane
        settings={settings}
        updateSettings={updateWorkflowSettings}
        writeSourceControlAiSettings={writeAiSettings}
      />
    )
  }
  if (state === 'default' || state === 'custom-prefix' || state === 'invalid-prefix') {
    return (
      <GitPane
        settings={settings}
        updateSettings={updateWorkflowSettings}
        writeSourceControlAiSettings={writeAiSettings}
        displayedGitUsername="sam"
      />
    )
  }
  return <GitProviderApiBudgetPane target={local} />
}

function git(state: GitState): Story['render'] {
  return (_, { globals }) => (
    <GitWorkflow key={state} state={state} environment={storyEnvironment(globals)} />
  )
}

export const BranchNamingAndBaseRefs: Story = {
  render: git('default'),
  async play({ canvas, userEvent }) {
    const input = canvas.getByRole('textbox', { name: 'Branch Prefix' })
    await expect(input).toHaveValue('sam')
    await expect(input).toHaveAttribute('readonly')
    await userEvent.click(canvas.getByRole('button', { name: 'Custom' }))
    await expect(input).toHaveValue('review')
    await userEvent.click(canvas.getByRole('button', { name: 'None' }))
    await expect(input).not.toBeInTheDocument()
  }
}
export const CustomBranchPrefix: Story = {
  render: git('custom-prefix'),
  async play({ canvas, userEvent }) {
    const input = canvas.getByRole('textbox', { name: 'Branch Prefix' })
    await expect(input).toHaveValue('review')
    await userEvent.clear(input)
    await userEvent.type(input, 'feature')
    await expect(input).toHaveValue('feature')
  }
}
export const InvalidBranchPrefix: Story = {
  render: git('invalid-prefix'),
  async play({ canvas }) {
    await expect(canvas.getByText(/^Prefix cannot contain spaces/)).toBeVisible()
  }
}
export const SourceControlAiActions: Story = {
  render: git('ai-enabled'),
  async play({ canvas, userEvent }) {
    const toggle = canvas.getByRole('switch', { name: 'Show Source Control AI actions' })
    await expect(toggle).toBeChecked()
    await expect(canvas.getByText('Action recipes', { exact: true })).toBeVisible()
    await userEvent.click(toggle)
    await expect(toggle).not.toBeChecked()
  }
}
export const SourceControlAiActionsDisabled: Story = {
  render: git('ai-disabled'),
  async play({ canvas }) {
    await expect(
      canvas.getByRole('switch', { name: 'Show Source Control AI actions' })
    ).not.toBeChecked()
  }
}
export const ProviderApiBudgets: Story = {
  render: git('budgets'),
  async play({ canvas }) {
    await expect(await canvas.findByText(/4128 of 5000 left/)).toBeVisible()
    await expect(await canvas.findByText(/827 of 2000 left,/)).toBeVisible()
  }
}
export const ProviderApiBudgetsLoading: Story = {
  render: git('budgets-loading'),
  async play({ canvas }) {
    await expect(await canvas.findByText('Loading GitHub API budget…')).toBeVisible()
    await expect(await canvas.findByText('Loading GitLab API budget...')).toBeVisible()
  }
}
export const ProviderApiBudgetsUnavailable: Story = {
  render: git('budgets-unavailable'),
  async play({ canvas, userEvent }) {
    await expect(await canvas.findByText('GitHub API budget is unavailable.')).toBeVisible()
    await expect(await canvas.findByText('GitLab API budget is unavailable.')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Refresh GitHub API budget' }))
    await expect(await canvas.findByText(/4128 of 5000 left/)).toBeVisible()
  }
}
export const GitLabWithoutBudgetHeaders: Story = {
  render: git('no-headers'),
  async play({ canvas }) {
    await expect(
      await canvas.findByText('This GitLab host did not return rate-limit headers.')
    ).toBeVisible()
  }
}
