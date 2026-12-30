import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import BotHomePanel from '@/components/bots/BotHomePanel'
import { storyEnvironment } from '../environment'
import { installBotFixture, scheduleSummary, useAgentFixture, type BotScenario } from './bot-data'

function SettingsPreview({
  scenario,
  globals
}: {
  scenario: BotScenario
  globals: Record<string, unknown>
}): React.JSX.Element {
  const ready = useAgentFixture(() => installBotFixture(scenario, storyEnvironment(globals)))
  return (
    <div className="h-[54rem] w-full max-w-lg overflow-hidden rounded-md border bg-background text-foreground">
      {ready ? <BotHomePanel /> : null}
    </div>
  )
}

const meta = {
  title: 'Agents/Bot Settings',
  component: BotHomePanel,
  render: (_args, { globals, id }) => (
    <SettingsPreview key={id} globals={globals} scenario="settings" />
  )
} satisfies Meta<typeof BotHomePanel>

export default meta

type Story = StoryObj<typeof meta>
const view =
  (scenario: BotScenario): Story['render'] =>
  (_args, { globals, id }) => <SettingsPreview key={id} globals={globals} scenario={scenario} />

export const ProposedSchedule: Story = {
  async play({ canvas, userEvent }) {
    const schedule = within(canvas.getByTestId('bot-settings-schedule'))
    const confirm = schedule.getByRole('button', { name: 'Confirm schedule' })
    await expect(confirm).toBeVisible()
    await userEvent.click(confirm)
    await waitFor(() => expect(confirm).not.toBeInTheDocument())
    await expect(schedule.getByRole('button', { name: 'Remove' })).toBeVisible()
  }
}

export const ConfirmedSchedule: Story = {
  render: view('scheduled'),
  async play({ canvas, userEvent }) {
    const schedule = within(canvas.getByTestId('bot-settings-schedule'))
    await expect(schedule.getByText(new RegExp(scheduleSummary))).toBeVisible()
    await expect(
      schedule.queryByRole('button', { name: 'Confirm schedule' })
    ).not.toBeInTheDocument()
    await userEvent.click(schedule.getByRole('button', { name: 'Remove' }))
    await expect(await schedule.findByText('No recurring runs.')).toBeVisible()
  }
}

export const NoSchedule: Story = {
  render: view('no-schedule'),
  async play({ canvas }) {
    await expect(canvas.getByText('No recurring runs.')).toBeVisible()
  }
}

export const WakeChannels: Story = {
  async play({ canvas, userEvent }) {
    const channel = canvas.getByTestId('bot-channel-pull-requests')
    await expect(channel).not.toBeChecked()
    channel.focus()
    await userEvent.keyboard(' ')
    await waitFor(() => expect(channel).toBeChecked())
  }
}

export const DisconnectedChannels: Story = {
  async play({ canvas, canvasElement, userEvent }) {
    await expect(canvas.getByRole('button', { name: 'Import Slack credentials' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Connect Gmail' }))
    await expect(await canvas.findByText('release@example.test')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Disconnect Gmail' }))
    const frame = within(canvasElement.ownerDocument.body)
    const dialog = await frame.findByRole('dialog', { name: 'Confirm Gmail change' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }))
    await expect(await canvas.findByRole('button', { name: 'Connect Gmail' })).toBeEnabled()
  }
}

export const ConnectedChannels: Story = {
  render: view('connected'),
  async play({ canvas }) {
    await expect(canvas.getByText('release@example.test')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Disconnect Gmail' })).toBeEnabled()
    await expect(canvas.getByRole('button', { name: 'Disconnect workspace' })).toBeEnabled()
  }
}

export const ChannelConnectionFailure: Story = {
  render: view('connection-failure'),
  async play({ canvas, userEvent }) {
    const connect = canvas.getByRole('button', { name: 'Connect Gmail' })
    await userEvent.click(connect)
    await expect(await canvas.findByText('Gmail authorization was not granted.')).toBeVisible()
    await expect(connect).toBeEnabled()
  }
}

export const NoAssignments: Story = {
  async play({ canvas }) {
    await expect(await canvas.findByText('No assignments yet.')).toBeVisible()
  }
}

export const BlockedAssignment: Story = {
  render: view('assignments'),
  async play({ canvas, userEvent }) {
    const tree = within(await canvas.findByTestId('bot-settings-assignments'))
    await expect(tree.getByText(/Collect release checks/)).toBeVisible()
    await expect(tree.getByText(/Verify the smoke report/)).toBeVisible()
    await expect(tree.getByText(/worker disconnected/i)).toBeVisible()
    await userEvent.click(tree.getByRole('button', { name: 'Retry' }))
    await expect(await tree.findByText(/attempt 2/)).toBeVisible()
  }
}
