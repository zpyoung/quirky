import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, within } from 'storybook/test'
import BotHomePanel from '@/components/bots/BotHomePanel'
import { storyEnvironment, type StoryEnvironment } from '../environment'
import {
  installBotFixture,
  itemQuestion,
  itemTitle,
  localBotName,
  useAgentFixture,
  type BotScenario
} from './bot-data'

function BotPreview({
  scenario,
  environment
}: {
  scenario: BotScenario
  environment: StoryEnvironment
}): React.JSX.Element {
  const ready = useAgentFixture(() => installBotFixture(scenario, environment))
  return (
    <div className="h-[44rem] w-full max-w-md overflow-hidden rounded-md border bg-background text-foreground">
      {ready ? <BotHomePanel /> : null}
    </div>
  )
}

const meta = {
  title: 'Agents/Bots',
  component: BotHomePanel,
  render: (_args, { globals, id }) => {
    const environment = storyEnvironment(globals)
    return (
      <BotPreview
        key={`${id}:${environment.data}:${environment.content}`}
        environment={environment}
        scenario="home"
      />
    )
  }
} satisfies Meta<typeof BotHomePanel>

export default meta

type Story = StoryObj<typeof meta>
const view =
  (scenario: BotScenario): Story['render'] =>
  (_args, { globals, id }) => (
    <BotPreview key={id} environment={storyEnvironment(globals)} scenario={scenario} />
  )

export const Home: Story = {
  async play({ canvas, userEvent }) {
    const row = canvas.getByRole('button', { name: new RegExp(itemTitle) })
    await expect(row).toBeVisible()
    row.focus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByText(itemQuestion)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Back to Home' }))
    await expect(canvas.getByRole('button', { name: new RegExp(itemTitle) })).toBeVisible()
  }
}

export const FirstRun: Story = {
  render: view('first-run'),
  async play({ canvas }) {
    await expect(canvas.getByText(/is getting to know your setup/)).toBeVisible()
  }
}

export const Paused: Story = {
  render: view('paused'),
  async play({ canvas, userEvent }) {
    const banner = canvas.getByTestId('bot-paused-banner')
    await expect(banner).toBeVisible()
    await userEvent.click(within(banner).getByRole('button', { name: 'Resume' }))
    await expect(await canvas.findByRole('button', { name: 'Pause' })).toBeEnabled()
  }
}

export const AllBotsPaused: Story = {
  render: view('all-paused'),
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Resume' })).toBeDisabled()
  }
}

export const NoBotSelected: Story = {
  render: view('unselected'),
  async play({ canvas }) {
    await expect(canvas.getByText(/Pick a bot in the sidebar/)).toBeVisible()
  }
}

export const Draft: Story = {
  render: view('draft'),
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(`New bot: ${localBotName}`)).toBeVisible()
    await expect(canvas.getByText('You only')).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Edit' }))
    await expect(canvas.getByRole('textbox', { name: 'Name' })).toHaveValue(localBotName)
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }))
    await expect(canvas.getByText(`New bot: ${localBotName}`)).toBeVisible()
  }
}

export const Create: Story = {
  render: view('create'),
  async play({ canvas }) {
    await expect(canvas.getByRole('heading', { name: 'New bot' })).toBeVisible()
    await expect(canvas.getByRole('textbox', { name: 'Name' })).toHaveValue('')
    await expect(canvas.getByRole('button', { name: 'Create bot' })).toBeDisabled()
  }
}

export const CreateFromTemplate: Story = {
  render: view('template'),
  async play({ canvas }) {
    await expect(canvas.getByRole('textbox', { name: 'Name' })).toHaveValue('Watcher')
    await expect(canvas.getByText(/waits for your confirmation in settings/)).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Create bot' })).toBeEnabled()
  }
}

export const Creating: Story = {
  render: view('creating'),
  async play({ canvas, userEvent }) {
    await userEvent.type(canvas.getByRole('textbox', { name: 'Name' }), 'Rollout Monitor')
    await userEvent.type(
      canvas.getByRole('textbox', { name: 'Instructions' }),
      'Report stalled release checks.'
    )
    const create = canvas.getByRole('button', { name: 'Create bot' })
    await userEvent.click(create)
    await expect(create).toBeDisabled()
    const cancel = canvas.getByRole('button', { name: 'Cancel' })
    await expect(cancel).toBeEnabled()
    await userEvent.click(cancel)

    const draft = within(canvas.getByTestId('bot-draft-card'))
    const createDraft = draft.getByRole('button', { name: 'Create bot' })
    await userEvent.click(createDraft)
    await expect(createDraft).toBeDisabled()
    await expect(draft.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  }
}

export const CreateFailureAndRetry: Story = {
  render: view('create-failure'),
  async play({ canvas, userEvent }) {
    const name = canvas.getByRole('textbox', { name: 'Name' })
    const instructions = canvas.getByRole('textbox', { name: 'Instructions' })
    await userEvent.type(name, 'Rollout Monitor')
    await userEvent.type(instructions, 'Report stalled release checks.')
    const create = canvas.getByRole('button', { name: 'Create bot' })
    await userEvent.click(create)
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Bot could not be saved')
    await expect(name).toHaveValue('Rollout Monitor')
    await userEvent.click(create)
    await expect(
      await canvas.findByText(/Rollout Monitor is getting to know your setup/)
    ).toBeVisible()
  }
}

export const ItemNeedsYou: Story = {
  render: view('item'),
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(itemQuestion)).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Resume with fresh limits' }))
    await expect(await canvas.findByText(/Item 12 · In progress/)).toBeVisible()
    await expect(canvas.queryByText(itemQuestion)).not.toBeInTheDocument()
  }
}

export const LoadingItem: Story = {
  render: view('item-loading'),
  async play({ canvas }) {
    await expect(canvas.getByText('Loading…')).toBeVisible()
  }
}

export const OutsiderItem: Story = {
  render: view('item-outsider'),
  async play({ canvas }) {
    await expect(canvas.getByText(/owner@example\.test · outsider floor/)).toBeVisible()
    await expect(canvas.getByText('Can you check release readiness?')).toBeVisible()
  }
}

export const WaitingItem: Story = {
  render: view('item-waiting'),
  async play({ canvas }) {
    await expect(canvas.getByTestId('bot-item-wait')).toHaveTextContent(
      'Waiting until smoke tests finish'
    )
  }
}

export const CompletedItem: Story = {
  render: view('item-done'),
  async play({ canvas }) {
    await expect(canvas.getByTestId('bot-item-journal')).toHaveTextContent('Smoke tests passed')
  }
}
