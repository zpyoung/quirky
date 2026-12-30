import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { scenarios } from './Workstreams-data'
import { renderWorkstreams, workstreamsTitle, type WorkstreamsArgs } from './Workstreams-views'

const meta = {
  title: 'Plugins/Workstreams',
  tags: ['bundled'],
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'Bundled Workstreams panel, with project records, agent progress, owner approvals, linked resources and pipeline controls. Uses the production sandbox with local command responses.'
      }
    }
  },
  argTypes: { scenario: { control: 'select', options: scenarios }, target: { control: false } },
  render: renderWorkstreams
} satisfies Meta<WorkstreamsArgs>

export default meta
type Story = StoryObj<WorkstreamsArgs>

export const Active: Story = {
  args: { scenario: 'active' },
  play: async ({ canvas }) => {
    const frame = canvas.getByTitle(workstreamsTitle)
    await expect(frame).toBeVisible()
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
  }
}
export const Empty: Story = { args: { scenario: 'empty' } }
export const Decisions: Story = { args: { scenario: 'decisions' } }
export const Archive: Story = { args: { scenario: 'archive' } }
export const Detail: Story = { args: { scenario: 'detail' } }
export const SessionsAndProgress: Story = { args: { scenario: 'sessions' } }
export const StageControls: Story = { args: { scenario: 'stages' } }
export const StageControlBusy: Story = {
  args: { scenario: 'stage-busy' },
  parameters: {
    docs: {
      description: {
        story: 'Choose Ask to advance to see the controls while a response is pending.'
      }
    }
  }
}
export const StageControlRetry: Story = {
  args: { scenario: 'stage-failure' },
  parameters: {
    docs: {
      description: {
        story:
          'The first request to advance is refused. Retry with the same handoff note to finish the stage.'
      }
    }
  }
}
export const ReadOnlyStage: Story = { args: { scenario: 'read-only' } }
export const LinkedResources: Story = { args: { scenario: 'resources' } }
export const LinkedResourcesRetry: Story = { args: { scenario: 'resource-retry' } }
export const LinkedWorkstreamTarget: Story = { args: { scenario: 'resource-target' } }
export const ApprovalTarget: Story = { args: { scenario: 'approval' } }
export const ApprovalRefused: Story = {
  args: { scenario: 'approval-refused' },
  parameters: {
    docs: {
      description: {
        story: 'Choose Approve to see the refusal after the owner approval has closed elsewhere.'
      }
    }
  }
}
export const NoProjectGrant: Story = { args: { scenario: 'no-grant' } }
export const LoadingProjects: Story = { args: { scenario: 'loading' } }
export const ProgressUnavailable: Story = { args: { scenario: 'progress-unavailable' } }
export const SafeClosePreview: Story = {
  args: { scenario: 'close-preview' },
  parameters: {
    docs: {
      description: {
        story: 'Open Safe close preview to see why the checkout will be kept before archiving.'
      }
    }
  }
}
