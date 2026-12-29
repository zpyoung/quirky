import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, fn } from 'storybook/test'
import { Input } from '@/components/ui/input'

const meta = {
  title: 'Primitives/Input',
  component: Input,
  tags: ['autodocs'],
  decorators: [
    (Story, { globals }) => (
      <div className={globals.theme === 'light' ? '' : 'dark'}>
        <div className="bg-background p-6 text-foreground">
          <Story />
        </div>
      </div>
    )
  ],
  render: (args) => (
    <label className="grid w-72 max-w-full gap-2 text-sm font-medium">
      Workspace name
      <Input {...args} />
    </label>
  ),
  args: {
    type: 'text',
    placeholder: 'e.g. Desktop app',
    disabled: false,
    readOnly: false,
    'aria-invalid': false,
    onChange: fn()
  },
  argTypes: {
    type: {
      control: 'select',
      options: ['text', 'email', 'password', 'search', 'tel', 'url'],
      description: 'Native input type. Choose the type that matches the expected value.'
    },
    placeholder: {
      control: 'text',
      description: 'An optional hint, not a substitute for the label.'
    },
    disabled: {
      control: 'boolean',
      description: 'Prevents editing and removes the field from tab order.'
    },
    readOnly: {
      control: 'boolean',
      description: 'Prevents editing while keeping the field focusable.'
    },
    'aria-invalid': {
      control: 'boolean',
      description: 'Signals an invalid value; pair it with a visible error message.'
    },
    onChange: { control: false, description: 'Runs when the user edits the value.' }
  }
} satisfies Meta<typeof Input>

export default meta

type Story = StoryObj<typeof meta>

export const Playground: Story = {}

export const Keyboard: Story = {
  async play({ args, canvas, userEvent }) {
    const input = canvas.getByRole('textbox', { name: 'Workspace name' })
    await userEvent.tab()
    await expect(input).toHaveFocus()
    await userEvent.keyboard('Project')
    await expect(input).toHaveValue('Project')
    await expect(args.onChange).toHaveBeenCalled()
  }
}

export const Disabled: Story = {
  args: { disabled: true, defaultValue: 'Archived workspace' },
  async play({ args, canvas, userEvent }) {
    const input = canvas.getByRole('textbox', { name: 'Workspace name' })
    await expect(input).toBeDisabled()
    await userEvent.tab()
    await expect(input).not.toHaveFocus()
    await userEvent.keyboard('Project')
    await expect(input).toHaveValue('Archived workspace')
    await expect(args.onChange).not.toHaveBeenCalled()
  }
}

export const FocusVisible: Story = { parameters: { pseudo: { focusVisible: true } } }
