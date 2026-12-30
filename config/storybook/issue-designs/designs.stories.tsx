import type { Meta, StoryObj } from '@storybook/react-vite'
import { storyEnvironment } from '../environment'
import { DesignPreview } from './design-preview'
import { Queue as QueueLayout } from './queue'
import { Workbench as WorkbenchLayout } from './workbench'
import { Flow as FlowLayout } from './flow'

const meta: Meta = { title: 'Plugins/Issues designs', tags: ['prototype'] }
export default meta

export const Queue: StoryObj = {
  name: 'A · Compact queue',
  render: (_, { globals }) => (
    <DesignPreview layout={QueueLayout} details="drawer" environment={storyEnvironment(globals)} />
  )
}

export const Workbench: StoryObj = {
  name: 'B · Split workbench',
  render: (_, { globals }) => (
    <DesignPreview
      layout={WorkbenchLayout}
      details="split"
      environment={storyEnvironment(globals)}
    />
  )
}

export const Flow: StoryObj = {
  name: 'C · Workflow board',
  render: (_, { globals }) => (
    <DesignPreview layout={FlowLayout} details="dialog" environment={storyEnvironment(globals)} />
  )
}
