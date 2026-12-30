import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect } from 'storybook/test'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger
} from '@/components/ui/accordion'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

const meta = { title: 'Controls/Layout', parameters: { layout: 'padded' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const WorkspaceCard: Story = {
  render: () => (
    <Card className="max-w-sm">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          Workspace summary
        </CardTitle>
        <CardDescription>Local development checkout</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>Branch: feature/preview</p>
        <Separator />
        <div className="flex h-5 items-center gap-3">
          <span>3 changes</span>
          <Separator orientation="vertical" decorative={false} />
          <span>Local only</span>
        </div>
      </CardContent>
    </Card>
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('heading', { name: 'Workspace summary' })).toBeVisible()
    await expect(canvas.getByRole('separator')).toHaveAttribute('aria-orientation', 'vertical')
  }
}

export const ScrollableActivity: Story = {
  render: () => (
    <ScrollArea
      type="always"
      className="h-40 max-w-sm rounded-md border"
      viewportTabIndex={0}
      viewportProps={{ role: 'region', 'aria-label': 'Recent activity' }}
    >
      <ul className="divide-y px-3 text-sm">
        {Array.from({ length: 12 }, (_, index) => (
          <li className="py-2" key={index}>
            Workspace check {index + 1} completed
          </li>
        ))}
      </ul>
    </ScrollArea>
  ),
  async play({ canvas, userEvent }) {
    await userEvent.tab()
    await expect(canvas.getByRole('region', { name: 'Recent activity' })).toHaveFocus()
    await expect(canvas.getByText('Workspace check 12 completed')).toBeInTheDocument()
  }
}

export const CollapsedDetails: Story = {
  render: () => (
    <Collapsible className="max-w-sm">
      <CollapsibleTrigger variant="row" className="px-2">
        Advanced details
      </CollapsibleTrigger>
      <CollapsibleContent className="px-2 text-sm text-muted-foreground">
        The workspace uses your default shell.
      </CollapsibleContent>
    </Collapsible>
  ),
  async play({ canvas, userEvent }) {
    const trigger = canvas.getByRole('button', { name: 'Advanced details' })
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText('The workspace uses your default shell.')).toBeVisible()
    await userEvent.keyboard(' ')
    await expect(trigger).toHaveAttribute('aria-expanded', 'false')
  }
}

export const AccordionSections: Story = {
  render: () => (
    <Accordion type="single" defaultValue="local" collapsible className="max-w-sm">
      <AccordionItem value="local">
        <AccordionTrigger>Local workspaces</AccordionTrigger>
        <AccordionContent>Run on this machine.</AccordionContent>
      </AccordionItem>
      <AccordionItem value="remote">
        <AccordionTrigger>Remote workspaces</AccordionTrigger>
        <AccordionContent>Run on a connected host.</AccordionContent>
      </AccordionItem>
      <AccordionItem value="archived" disabled>
        <AccordionTrigger>Archived workspaces</AccordionTrigger>
        <AccordionContent>No archived workspaces.</AccordionContent>
      </AccordionItem>
    </Accordion>
  ),
  async play({ canvas, userEvent }) {
    const local = canvas.getByRole('button', { name: 'Local workspaces' })
    const remote = canvas.getByRole('button', { name: 'Remote workspaces' })
    await expect(canvas.getByText('Run on this machine.')).toBeVisible()
    await userEvent.tab()
    await userEvent.keyboard('{ArrowDown}')
    await expect(remote).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(canvas.getByText('Run on a connected host.')).toBeVisible()
    await expect(local).toHaveAttribute('aria-expanded', 'false')
    await expect(canvas.getByRole('button', { name: 'Archived workspaces' })).toBeDisabled()
  }
}

export const KeyboardTabs: Story = {
  render: () => (
    <Tabs defaultValue="overview" className="max-w-sm">
      <TabsList aria-label="Workspace sections" variant="line">
        <TabsTrigger value="overview">Overview</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
        <TabsTrigger value="remote" disabled>
          Remote
        </TabsTrigger>
      </TabsList>
      <TabsContent value="overview">This workspace is kept on your machine.</TabsContent>
      <TabsContent value="activity">No recent activity.</TabsContent>
      <TabsContent value="remote">No host connected.</TabsContent>
    </Tabs>
  ),
  async play({ canvas, userEvent }) {
    await expect(canvas.getByRole('tabpanel', { name: 'Overview' })).toBeVisible()
    await userEvent.tab()
    await userEvent.keyboard('{ArrowRight}')
    await expect(canvas.getByRole('tab', { name: 'Activity', selected: true })).toHaveFocus()
    await expect(canvas.getByRole('tabpanel', { name: 'Activity' })).toHaveTextContent(
      'No recent activity.'
    )
    await userEvent.keyboard('{ArrowRight}')
    await expect(canvas.getByRole('tab', { name: 'Overview', selected: true })).toHaveFocus()
  }
}
