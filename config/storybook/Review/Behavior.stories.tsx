import { useEffect, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import { setReviewBehaviorOpen } from '@/components/behavior-review/review-behavior-memory'
import { GitLabFileList } from '@/components/gitlab-item-dialog/gitlab-file-list'
import { PRFilesCombinedDiffViewer } from '@/components/pull-request-page/files/combined-diff-viewer'
import type { TaskSourceContext } from '../../../src/shared/task-source-context'
import {
  baseSha,
  behaviorFile,
  headSha,
  hostedSource,
  installHostedAnalysis,
  mergeDetails,
  mergeFiles,
  pullFiles,
  type AnalysisScenario,
  type HostedProvider
} from './review-data'
import { repositoryPath } from './source-data'

type HostedAnalysisArgs = {
  provider: HostedProvider
  scenario: AnalysisScenario
}

function HostedAnalysisFixture({
  provider,
  scenario,
  source,
  onReady
}: HostedAnalysisArgs & {
  source: TaskSourceContext
  onReady: (ready: boolean) => void
}) {
  useEffect(() => {
    const restore = installHostedAnalysis(provider, scenario)
    onReady(true)
    return () => {
      setReviewBehaviorOpen(
        JSON.stringify([
          `environment:${source.projectId}`,
          JSON.stringify([source.repoId, provider, mergeDetails.item.number])
        ]),
        false
      )
      restore()
    }
  }, [provider, scenario, source, onReady])
  return null
}

function HostedAnalysis({ provider, scenario }: HostedAnalysisArgs) {
  const [source] = useState(() => hostedSource(provider, scenario))
  const [installed, setInstalled] = useState(false)
  return (
    <>
      {installed && <HostedAnalysisSurface provider={provider} source={source} />}
      <HostedAnalysisFixture
        provider={provider}
        scenario={scenario}
        source={source}
        onReady={setInstalled}
      />
    </>
  )
}

function HostedAnalysisSurface({
  provider,
  source
}: {
  provider: HostedProvider
  source: TaskSourceContext
}) {
  if (provider === 'gitlab') {
    return (
      <div className="mx-auto flex max-w-3xl flex-col gap-2 p-4">
        <GitLabFileList
          details={mergeDetails}
          files={mergeFiles}
          repoSelector={{ repoPath: repositoryPath, sourceContext: source }}
        />
      </div>
    )
  }
  return (
    <div className="h-[32rem] min-w-0 overflow-hidden rounded-md border">
      <PRFilesCombinedDiffViewer
        files={pullFiles}
        comments={[]}
        repoPath={repositoryPath}
        repoId={source.projectId}
        sourceContext={source}
        prNumber={mergeDetails.item.number}
        prUrl="https://github.example.invalid/signal/desktop/pull/42"
        headSha={headSha}
        baseSha={baseSha}
        pendingViewedPaths={new Set()}
        onCommentAdded={() => undefined}
        onViewedChange={async () => false}
      />
    </div>
  )
}

const meta = {
  title: 'Review/Behavior',
  component: HostedAnalysis,
  render: (args, { id }) => (
    <HostedAnalysis key={JSON.stringify([id, args.provider, args.scenario])} {...args} />
  ),
  tags: ['optional'],
  parameters: {
    layout: 'padded',
    docs: {
      description: {
        component:
          'Optional Code Intelligence comparisons in the GitLab and GitHub changed-files views. The catalog uses a fixture host and never contacts a forge.'
      }
    }
  }
} satisfies Meta<typeof HostedAnalysis>

export default meta

type Story = StoryObj<typeof meta>

const openBehavior = async ({ canvas, userEvent }: Parameters<NonNullable<Story['play']>>[0]) => {
  await userEvent.click(await canvas.findByRole('button', { name: 'Behavior' }))
}

export const GitLabDetails: Story = {
  args: { provider: 'gitlab', scenario: 'details' },
  play: async (context) => {
    await openBehavior(context)
    const { canvas, userEvent } = context
    await expect(await canvas.findByText('Retry limit changed')).toBeVisible()
    const show = canvas.getByRole('button', { name: /^Show change: Retry limit changed/ })
    await userEvent.click(show)
    await expect(show).toHaveFocus()
    await expect(canvas.getByText(`Showing ${behaviorFile}, line 12`)).toBeInTheDocument()
    const citedLine = canvas.getByText('+export const retryLimit = Infinity')
    await expect(citedLine).toHaveAttribute('aria-current', 'true')
    const toggle = canvas.getByRole('button', { name: 'Behavior' })
    await userEvent.click(toggle)
    await expect(canvas.queryByText('Retry limit changed')).not.toBeInTheDocument()
    await expect(citedLine).not.toHaveAttribute('aria-current')
    await userEvent.click(toggle)
    await expect(await canvas.findByText('Retry limit changed')).toBeVisible()
    await expect(canvas.queryByText(`Showing ${behaviorFile}, line 12`)).not.toBeInTheDocument()
    await expect(canvas.getByText('-export const retryLimit = 3')).not.toHaveAttribute(
      'aria-current'
    )
  }
}

export const GitHubSourceExcerpt: Story = {
  args: { provider: 'github', scenario: 'details' },
  play: async (context) => {
    await openBehavior(context)
    const { canvas, userEvent } = context
    const column = await canvas.findByRole('complementary', { name: 'Behavioral changes' })
    await expect(column).toBeVisible()
    await userEvent.click(await within(column).findByRole('button', { name: 'Next change' }))
    await expect(await within(column).findByText(`Source after: ${behaviorFile}`)).toBeVisible()
    await expect(
      await within(column).findByText('export const retryLimit = Infinity')
    ).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Close behavioral changes' }))
    await expect(column).not.toBeInTheDocument()
    await expect(canvas.getByRole('button', { name: 'Behavior' })).toHaveFocus()
    await openBehavior(context)
    await expect(
      await canvas.findByRole('complementary', { name: 'Behavioral changes' })
    ).toBeVisible()
    await expect(canvas.queryByText('export const retryLimit = Infinity')).not.toBeInTheDocument()
  }
}

export const NoBehavioralChanges: Story = {
  args: { provider: 'github', scenario: 'empty' },
  play: async (context) => {
    await openBehavior(context)
    await expect(await context.canvas.findByText(/No behavioral changes were found/)).toBeVisible()
  }
}

export const ComparisonInProgress: Story = {
  args: { provider: 'gitlab', scenario: 'progress' },
  play: async (context) => {
    await openBehavior(context)
    await expect(await context.canvas.findByText('Comparing behavior, 2 of 5 files')).toBeVisible()
  }
}

export const ComparisonFailed: Story = {
  args: { provider: 'github', scenario: 'failed' },
  play: async (context) => {
    await openBehavior(context)
    await expect(await context.canvas.findByText('Couldn’t compare behavior.')).toBeVisible()
  }
}

export const RetryComparison: Story = {
  args: { provider: 'github', scenario: 'failed' },
  play: async (context) => {
    await openBehavior(context)
    const { canvas, userEvent } = context
    await userEvent.click(await canvas.findByRole('button', { name: 'Check again' }))
    await expect(await canvas.findByText('Retry limit changed')).toBeVisible()
    await expect(canvas.queryByText('Couldn’t compare behavior.')).not.toBeInTheDocument()
  }
}

export const ProjectAccessRequired: Story = {
  args: { provider: 'gitlab', scenario: 'not-granted' },
  play: async (context) => {
    await openBehavior(context)
    await expect(await context.canvas.findByText(/Give it access in Settings/)).toBeVisible()
  }
}

export const AnalyzerUnavailable: Story = {
  args: { provider: 'gitlab', scenario: 'disabled' },
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('group', { name: behaviorFile })).toBeVisible()
    await expect(canvas.queryByRole('button', { name: 'Behavior' })).not.toBeInTheDocument()
  }
}
