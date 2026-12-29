import type { Meta, StoryObj } from '@storybook/react-vite'
import { DesignPreview } from './design-preview'
import { Queue as QueueLayout } from './queue'
import { Workbench as WorkbenchLayout } from './workbench'
import { Flow as FlowLayout } from './flow'

const meta: Meta = { title: 'Plugins/Issues designs' }
export default meta

export const Queue: StoryObj = {
  name: 'A · Compact queue',
  render: (_, { globals }) => (
    <DesignPreview layout={QueueLayout} details="drawer" dark={globals.theme === 'dark'} />
  )
}

export const Workbench: StoryObj = {
  name: 'B · Split workbench',
  render: (_, { globals }) => (
    <DesignPreview layout={WorkbenchLayout} details="split" dark={globals.theme === 'dark'} />
  )
}

export const Flow: StoryObj = {
  name: 'C · Workflow board',
  render: (_, { globals }) => (
    <DesignPreview layout={FlowLayout} details="dialog" dark={globals.theme === 'dark'} />
  )
}
