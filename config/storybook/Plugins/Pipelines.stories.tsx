import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { renderPipelinesPanel, type PipelineArgs } from './Pipelines-views'

const meta: Meta<PipelineArgs> = {
  title: 'Plugins/Pipelines/Panel',
  tags: ['bundled'],
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'Bundled Pipelines plugin panel. The installed panel document runs in its production sandbox with a story-local project and command bridge.'
      }
    }
  },
  render: renderPipelinesPanel
}

export default meta
type Story = StoryObj<PipelineArgs>

// The sandbox has an opaque origin; Playwright asserts the document's internal state.
const panel: Pick<Story, 'play'> = {
  async play({ canvas }) {
    await expect(canvas.getByTitle('Pipelines')).toBeVisible()
    await expect(canvas.getByTitle('Pipelines')).toHaveAttribute('sandbox', 'allow-scripts')
  }
}

export const Library: Story = { ...panel, args: { screen: 'library' } }
export const EmptyLibrary: Story = { ...panel, args: { screen: 'empty' } }
export const VisualEditor: Story = { ...panel, args: { screen: 'canvas' } }
export const InvalidDefinition: Story = { ...panel, args: { screen: 'invalid-definition' } }
export const Launch: Story = { ...panel, args: { screen: 'launch' } }
export const LaunchUnavailable: Story = { ...panel, args: { screen: 'launch-blocked' } }
export const LoadingLibrary: Story = { ...panel, args: { screen: 'loading' } }
export const RunHistory: Story = { ...panel, args: { screen: 'history' } }
export const EmptyHistory: Story = { ...panel, args: { screen: 'history-empty' } }
export const RunDetail: Story = { ...panel, args: { screen: 'detail' } }
export const RunAccessLost: Story = { ...panel, args: { screen: 'run-access-lost' } }
export const StageHandoff: Story = { ...panel, args: { screen: 'handoff' } }
export const WaitingForApproval: Story = { ...panel, args: { screen: 'approval' } }
export const RunRecovery: Story = { ...panel, args: { screen: 'recovery' } }
export const ReplayContent: Story = { ...panel, args: { screen: 'replay' } }
export const ReplayRecheck: Story = { ...panel, args: { screen: 'recheck' } }
export const Settings: Story = { ...panel, args: { screen: 'settings' } }
export const PairedReadOnly: Story = { ...panel, args: { screen: 'paired' } }
export const LoadFailed: Story = { ...panel, args: { screen: 'load-failed' } }
export const NoApprovedProjects: Story = { ...panel, args: { screen: 'no-access' } }
