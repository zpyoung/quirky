import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { renderExplorer, type ExplorerArgs } from './SystemExplorer-views'

const meta = {
  title: 'Plugins/System Explorer',
  tags: ['bundled'],
  parameters: {
    layout: 'fullscreen',
    docs: {
      description: {
        component:
          'Bundled Code Intelligence panel. All indexes and source excerpts are local story fixtures; the sandbox never indexes or opens real files.'
      }
    }
  },
  render: renderExplorer,
  play: async ({ canvas }) => {
    // The production sandbox is opaque to the parent. Inner interactions run in the frame in E2E.
    await expect(canvas.getByTitle('System Explorer')).toBeVisible()
  }
} satisfies Meta<ExplorerArgs>

export default meta
type Story = StoryObj<ExplorerArgs>

export const NoIndex: Story = { args: { screen: 'noIndex' } }
export const RefreshIndex: Story = { args: { screen: 'refresh' } }
export const RefreshFailure: Story = { args: { screen: 'refreshFailure' } }
export const IndexPicker: Story = { args: { screen: 'picker' } }
export const SearchAndTree: Story = { args: { screen: 'search' } }
export const SearchNoMatches: Story = { args: { screen: 'emptySearch' } }
export const Diagram: Story = { args: { screen: 'diagram' } }
export const Path: Story = { args: { screen: 'path' } }
export const Failure: Story = { args: { screen: 'failure' } }
export const Requirements: Story = { args: { screen: 'requirements' } }
export const CitedSource: Story = {
  args: { screen: 'source' },
  parameters: {
    docs: {
      description: {
        story:
          'Activate the selected citation in the tree to read its indexed lines. Close source to go back to the tree.'
      }
    }
  }
}
export const ChangedSource: Story = {
  args: { screen: 'changedSource' },
  parameters: {
    docs: {
      description: {
        story: 'Open the selected citation to see why changed source cannot be shown.'
      }
    }
  }
}
export const RecordedRuns: Story = {
  args: { screen: 'recordedRuns' },
  parameters: {
    docs: {
      description: {
        story:
          'Show the recorded path for the selected handler. Close the path to return to the Explorer tree.'
      }
    }
  }
}
export const RecordedPath: Story = {
  args: { screen: 'recordedPath' },
  parameters: {
    docs: {
      description: {
        story:
          'A restored path from an imported staging run. Show evidence on the recorded step to see its span and duration.'
      }
    }
  }
}
export const RecordedRunBuildMismatch: Story = { args: { screen: 'recordedRunBuildMismatch' } }
export const Comparison: Story = {
  args: { screen: 'comparison' },
  parameters: {
    docs: {
      description: {
        story:
          'A restored review comparison with a changed batch limit. Expand either side to inspect its cited source, or show all capabilities to leave the comparison.'
      }
    }
  }
}
export const ComparisonEmpty: Story = { args: { screen: 'comparisonEmpty' } }
export const ComparisonUnavailable: Story = { args: { screen: 'comparisonUnavailable' } }
export const ConnectionLost: Story = { args: { screen: 'offline' } }
export const NoProjectAccess: Story = { args: { screen: 'noAccess' } }
