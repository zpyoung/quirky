import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import {
  renderEvaluations,
  renderEvaluationDatasetCase,
  renderEvaluationDeploymentDetail,
  renderEvaluationDeployments,
  renderEvaluationExperiment,
  renderEvaluationIssueOutcome,
  renderEvaluationLoopDetail,
  renderEvaluationLoops,
  renderEvaluationProposal,
  renderEvaluationReviewerComparison,
  renderEvaluationSearches,
  renderEvaluationSearchPlan,
  renderEvaluationSelection,
  renderEvaluationTradeoffDetail,
  renderEvaluationTradeoffEntry,
  renderEvaluationTradeoffs,
  renderEvaluationVerification,
  renderEvaluationVerificationObjection,
  renderEvaluationWorkTask,
  runDetailArgs,
  type EvaluationsArgs
} from './Evaluations-views'

const meta = {
  title: 'Plugins/Evaluations',
  tags: ['optional-plugin'],
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'Optional first-party plugin. The real Evaluations panel reads local story data through a sandboxed bridge; it does not contact Pipelines or start an evaluation worker.'
      }
    }
  },
  args: { section: 'runs', scenario: 'ready' },
  render: renderEvaluations,
  // The real panel is opaque to the preview document. Browser coverage checks its inner controls.
  async play({ canvas }) {
    const frame = await canvas.findByTitle('Evaluations')
    await expect(frame).toBeVisible()
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  }
} satisfies Meta<EvaluationsArgs>

export default meta

type Story = StoryObj<typeof meta>

export const Overview: Story = {}
export const Runs: Story = { args: { filter: { status: 'running' } } }
export const RunDetail: Story = { args: runDetailArgs }
export const RunDetailPending: Story = { args: { runId: 'run-1041' } }
export const RunNotStored: Story = { args: { runId: 'run-not-retained' } }
export const Empty: Story = { args: { scenario: 'empty' } }
export const NoApprovedProjects: Story = { args: { scenario: 'no-projects' } }
export const Loading: Story = { args: { scenario: 'busy' } }
export const ReadFailed: Story = { args: { scenario: 'retry' } }
export const ProjectAccessRevoked: Story = { args: { scenario: 'denied' } }
export const ReadOnly: Story = { args: { scenario: 'read-only' } }
export const ProviderUnavailable: Story = { args: { scenario: 'provider-unavailable' } }
export const ObservationPaused: Story = { args: { scenario: 'paused' } }

export const Outcomes: Story = { args: { section: 'outcomes' } }
export const IssueOutcome: Story = {
  args: { section: 'outcomes' },
  render: renderEvaluationIssueOutcome
}
export const OutcomesNotConfigured: Story = { args: { section: 'outcomes', scenario: 'empty' } }
export const Loops: Story = { args: { section: 'outcomes' }, render: renderEvaluationLoops }
export const LoopDetail: Story = {
  args: { section: 'outcomes' },
  render: renderEvaluationLoopDetail
}
export const LoopsEmpty: Story = {
  args: { section: 'outcomes', scenario: 'empty' },
  render: renderEvaluationLoops
}
export const LoopCountsOnly: Story = {
  args: { section: 'outcomes', scenario: 'read-only' },
  render: renderEvaluationLoops
}
export const Verification: Story = {
  args: { section: 'outcomes' },
  render: renderEvaluationVerification
}
export const VerificationObjection: Story = {
  args: { section: 'outcomes' },
  render: renderEvaluationVerificationObjection
}
export const Work: Story = { args: { section: 'work' } }
export const WorkTask: Story = { args: { section: 'work' }, render: renderEvaluationWorkTask }
export const WorkEmpty: Story = { args: { section: 'work', scenario: 'empty' } }
export const Datasets: Story = { args: { section: 'datasets' } }
export const DatasetCase: Story = {
  args: { section: 'datasets' },
  render: renderEvaluationDatasetCase
}
export const DatasetsEmpty: Story = { args: { section: 'datasets', scenario: 'empty' } }
export const DatasetVaultKeyLost: Story = {
  args: { section: 'datasets', scenario: 'vault-key-lost' }
}
export const DatasetCountsOnly: Story = { args: { section: 'datasets', scenario: 'read-only' } }
export const Reviewers: Story = { args: { section: 'reviewers' } }
export const ReviewerComparison: Story = {
  args: { section: 'reviewers' },
  render: renderEvaluationReviewerComparison
}
export const ReviewersEmpty: Story = { args: { section: 'reviewers', scenario: 'empty' } }
export const ReviewerCountsOnly: Story = { args: { section: 'reviewers', scenario: 'read-only' } }
export const Experiments: Story = { args: { section: 'experiments' } }
export const Experiment: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationExperiment
}
export const ExperimentsEmpty: Story = { args: { section: 'experiments', scenario: 'empty' } }
export const ExperimentCountsOnly: Story = {
  args: { section: 'experiments', scenario: 'read-only' }
}
export const Searches: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationSearches
}
export const SearchPlan: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationSearchPlan
}
export const SearchesEmpty: Story = {
  args: { section: 'experiments', scenario: 'empty' },
  render: renderEvaluationSearches
}
export const SearchCountsOnly: Story = {
  args: { section: 'experiments', scenario: 'read-only' },
  render: renderEvaluationSearches
}
export const Tradeoffs: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationTradeoffs
}
export const TradeoffDetail: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationTradeoffDetail
}
export const TradeoffEntry: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationTradeoffEntry
}
export const TradeoffsEmpty: Story = {
  args: { section: 'experiments', scenario: 'empty' },
  render: renderEvaluationTradeoffs
}
export const TradeoffCountsOnly: Story = {
  args: { section: 'experiments', scenario: 'read-only' },
  render: renderEvaluationTradeoffs
}
export const Deployments: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationDeployments
}
export const DeploymentDetail: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationDeploymentDetail
}
export const DeploymentsEmpty: Story = {
  args: { section: 'experiments', scenario: 'empty' },
  render: renderEvaluationDeployments
}
export const DeploymentCountsOnly: Story = {
  args: { section: 'experiments', scenario: 'read-only' },
  render: renderEvaluationDeployments
}
export const Selection: Story = {
  args: { section: 'experiments' },
  render: renderEvaluationSelection
}
export const SelectionDisabled: Story = {
  args: { section: 'experiments', scenario: 'selection-disabled' },
  render: renderEvaluationSelection
}
export const SelectionEmpty: Story = {
  args: { section: 'experiments', scenario: 'empty' },
  render: renderEvaluationSelection
}
export const SelectionCountsOnly: Story = {
  args: { section: 'experiments', scenario: 'read-only' },
  render: renderEvaluationSelection
}
export const Improvements: Story = { args: { section: 'improvements' } }
export const ProposedChange: Story = {
  args: { section: 'improvements' },
  render: renderEvaluationProposal
}
export const ImprovementCountsOnly: Story = {
  args: { section: 'improvements', scenario: 'read-only' }
}
