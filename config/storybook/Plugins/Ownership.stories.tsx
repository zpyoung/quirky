import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import { ownershipDocs, renderOwnershipPanel, type OwnershipArgs } from './Ownership-views'

const meta = {
  title: 'Plugins/Ownership',
  tags: ['optional-plugin'],
  parameters: {
    layout: 'fullscreen',
    docs: { description: { component: ownershipDocs } }
  },
  render: renderOwnershipPanel,
  // The real panel has an opaque origin. Playwright inspects its UI via frame locators.
  play: async ({ canvas }) => {
    await expect(canvas.findByTitle('Ownership')).resolves.toBeVisible()
  }
} satisfies Meta<OwnershipArgs>

export default meta
type Story = StoryObj<typeof meta>

export const Overview: Story = { args: { screen: 'overview' } }
export const Proposals: Story = { args: { screen: 'proposals' } }
export const Changes: Story = { args: { screen: 'changes' } }
export const ChangeDetail: Story = { args: { screen: 'detail' } }
export const UnverifiedChange: Story = { args: { screen: 'unverified' } }
export const Domains: Story = { args: { screen: 'domains' } }
export const Rules: Story = { args: { screen: 'rules' } }
export const Consultation: Story = { args: { screen: 'consultation' } }
export const Pilot: Story = { args: { screen: 'pilot' } }
export const StoredData: Story = { args: { screen: 'stored-data' } }
export const Empty: Story = { args: { screen: 'empty' } }
export const NoApprovedProjects: Story = { args: { screen: 'no-projects' } }
export const Loading: Story = { args: { screen: 'loading' } }
export const ReadOnly: Story = { args: { screen: 'read-only' } }
export const ProjectAccessDenied: Story = { args: { screen: 'denied' } }
export const ReadFailed: Story = { args: { screen: 'retry' } }
